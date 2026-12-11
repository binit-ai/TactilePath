import amqp, { type Channel } from 'amqplib';

export const EXCHANGE = 'hazards.events';
export const DLX = 'dlx.hazards';

let channel: Channel | null = null;

export async function getRabbitChannel(): Promise<Channel> {
  if (channel) return channel;
  const url = process.env.RABBITMQ_URL;
  if (!url) {
    throw new Error('RABBITMQ_URL environment variable is required');
  }

  for (let attempt = 1; attempt <= 15; attempt++) {
    try {
      const conn = await amqp.connect(url);
      const ch = await conn.createChannel();

      await ch.assertExchange(EXCHANGE, 'topic', { durable: true });
      await ch.assertExchange(DLX, 'topic', { durable: true });
      await ch.assertQueue('q.dlq', { durable: true });
      await ch.bindQueue('q.dlq', DLX, '#');

      // Dead-letter routing captures unprocessable payloads without blocking consumers.
      await ch.assertQueue('q.verify', {
        durable: true,
        arguments: { 'x-dead-letter-exchange': DLX, 'x-dead-letter-routing-key': 'q.verify.dead' }
      });
      await ch.bindQueue('q.verify', EXCHANGE, 'hazard.reported');

      await ch.assertQueue('q.geospatial', {
        durable: true,
        arguments: { 'x-dead-letter-exchange': DLX, 'x-dead-letter-routing-key': 'q.geospatial.dead' }
      });
      await ch.bindQueue('q.geospatial', EXCHANGE, 'hazard.verified');

      channel = ch;
      return ch;
    } catch {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw new Error('Could not connect to RabbitMQ');
}

export async function publishEvent(routingKey: string, payload: Record<string, unknown>) {
  const ch = await getRabbitChannel();
  ch.publish(EXCHANGE, routingKey, Buffer.from(JSON.stringify(payload)), {
    persistent: true,
    contentType: 'application/json'
  });
}
