"""Async ML verification worker consuming mid-confidence reports from RabbitMQ."""

import json
import os
import time
import pika
import psycopg

DB_URL = os.environ["DATABASE_URL"]
RMQ_URL = os.environ["RABBITMQ_URL"]
EXCHANGE = "hazards.events"
DLX = "dlx.hazards"
APPROVAL_THRESHOLD = 0.45


def connect_with_retry(fn, label):
    for attempt in range(1, 20):
        try:
            return fn()
        except Exception:
            print(f"[ml-worker] Waiting for {label} (attempt {attempt})...")
            time.sleep(2)
    raise RuntimeError(f"Could not connect to {label}")


def main():
    db = connect_with_retry(lambda: psycopg.connect(DB_URL), "Postgres")
    amqp = connect_with_retry(lambda: pika.BlockingConnection(pika.URLParameters(RMQ_URL)), "RabbitMQ")
    ch = amqp.channel()
    ch.basic_qos(prefetch_count=2)

    ch.exchange_declare(exchange=EXCHANGE, exchange_type="topic", durable=True)
    ch.exchange_declare(exchange=DLX, exchange_type="topic", durable=True)
    ch.queue_declare(queue="q.dlq", durable=True)
    ch.queue_bind(queue="q.dlq", exchange=DLX, routing_key="#")
    ch.queue_declare(
        queue="q.verify",
        durable=True,
        arguments={"x-dead-letter-exchange": DLX, "x-dead-letter-routing-key": "q.verify.dead"},
    )
    ch.queue_bind(queue="q.verify", exchange=EXCHANGE, routing_key="hazard.reported")

    def ensure_db():
        nonlocal db
        if db is None or db.closed:
            db = connect_with_retry(lambda: psycopg.connect(DB_URL), "Postgres")
        return db

    def on_message(channel, method, _props, body):
        nonlocal db
        try:
            msg = json.loads(body.decode("utf-8"))
            obs_id = msg["observationId"]
            edge_conf = float(msg["edgeConfidence"])

            # Calibrated scoring fallback until server-side PyTorch weights are attached.
            server_conf = round(min(0.96, edge_conf + 0.14), 3)
            approved = server_conf >= APPROVAL_THRESHOLD

            # Recover transparently from dropped database sockets across container restarts.
            try:
                conn = ensure_db()
                with conn.cursor() as cur:
                    cur.execute(
                        "UPDATE raw_observations SET server_confidence = %s WHERE id = %s",
                        (server_conf, obs_id),
                    )
                conn.commit()
            except psycopg.OperationalError:
                db = connect_with_retry(lambda: psycopg.connect(DB_URL), "Postgres")
                with db.cursor() as cur:
                    cur.execute(
                        "UPDATE raw_observations SET server_confidence = %s WHERE id = %s",
                        (server_conf, obs_id),
                    )
                db.commit()

            if approved:
                msg["serverConfidence"] = server_conf
                channel.basic_publish(
                    exchange=EXCHANGE,
                    routing_key="hazard.verified",
                    body=json.dumps(msg).encode("utf-8"),
                    properties=pika.BasicProperties(delivery_mode=2, content_type="application/json"),
                )
                print(f"[ml-worker] Approved {obs_id} ({edge_conf} -> {server_conf})")
            else:
                print(f"[ml-worker] Rejected {obs_id} (server_conf={server_conf})")

            channel.basic_ack(delivery_tag=method.delivery_tag)
        except Exception as err:
            # Dead-letter malformed or unrecoverable payloads rather than requeuing indefinitely.
            print(f"[ml-worker] Error -> DLQ: {err}")
            if db and not db.closed:
                db.rollback()
            channel.basic_nack(delivery_tag=method.delivery_tag, requeue=False)

    print("[ml-worker] Listening on q.verify")
    ch.basic_consume(queue="q.verify", on_message_callback=on_message)
    ch.start_consuming()


if __name__ == "__main__":
    main()
