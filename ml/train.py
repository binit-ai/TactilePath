"""Fine-tune YOLOv8n on sidewalk accessibility hazards and auxiliary privacy classes."""

import argparse
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description="Train TactilePath YOLOv8n edge model")
    parser.add_argument("--data", default="ml/dataset.yaml")
    parser.add_argument("--model", default="yolov8n.pt")
    parser.add_argument("--epochs", type=int, default=80)
    parser.add_argument("--imgsz", type=int, default=416)
    parser.add_argument("--batch", type=int, default=32)
    args = parser.parse_args()

    from ultralytics import YOLO

    model = YOLO(args.model)
    results = model.train(data=args.data, epochs=args.epochs, imgsz=args.imgsz, batch=args.batch, cos_lr=True)
    metrics = model.val(data=args.data, split="test")
    print(f"Best weights: {Path(results.save_dir) / 'weights/best.pt'}")
    print(f"Test mAP@50: {metrics.box.map50:.4f} | mAP@50-95: {metrics.box.map:.4f}")


if __name__ == "__main__":
    main()
