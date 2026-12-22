"""Fine-tune YOLOv8n-cls on Project Sidewalk, evaluate on held-out test split, and export FP32 + INT8 ONNX."""

import argparse
import json
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort
from onnxruntime.quantization import QuantType, quantize_dynamic
from PIL import Image
from sklearn.metrics import classification_report, confusion_matrix, f1_score
from ultralytics import YOLO


def preprocess_yolov8_cls(img_path: Path, imgsz: int = 224) -> np.ndarray:
    """Match Ultralytics YOLOv8-cls val/predict preprocessing: center-crop square -> resize -> RGB [0,1] NCHW."""
    img = Image.open(img_path).convert("RGB")
    w, h = img.size
    m = min(w, h)
    left = (w - m) // 2
    top = (h - m) // 2
    img = img.crop((left, top, left + m, top + m)).resize((imgsz, imgsz), Image.BILINEAR)
    arr = np.asarray(img, dtype=np.float32) / 255.0
    arr = np.transpose(arr, (2, 0, 1))[None, ...]  # [1, 3, H, W]
    return np.ascontiguousarray(arr)


def evaluate_onnx(onnx_path: Path, test_dir: Path, class_names: list[str], imgsz: int = 224) -> dict:
    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    input_name = sess.get_inputs()[0].name
    name_to_idx = {name: i for i, name in enumerate(class_names)}

    y_true, y_pred, times_ms = [], [], []
    for cls_name in class_names:
        cls_dir = test_dir / cls_name
        if not cls_dir.exists():
            continue
        for img_path in sorted(cls_dir.glob("*.jpg")):
            x = preprocess_yolov8_cls(img_path, imgsz)
            t0 = time.perf_counter()
            out = sess.run(None, {input_name: x})[0][0]
            times_ms.append((time.perf_counter() - t0) * 1000.0)
            y_true.append(name_to_idx[cls_name])
            y_pred.append(int(np.argmax(out)))

    y_true_arr = np.array(y_true)
    y_pred_arr = np.array(y_pred)
    acc = float((y_true_arr == y_pred_arr).mean())
    macro_f1 = float(f1_score(y_true_arr, y_pred_arr, average="macro"))
    report = classification_report(y_true_arr, y_pred_arr, target_names=class_names, output_dict=True)
    cm = confusion_matrix(y_true_arr, y_pred_arr).tolist()

    return {
        "model": onnx_path.name,
        "size_mb": round(onnx_path.stat().st_size / 1e6, 2),
        "test_samples": len(y_true),
        "top1_accuracy": round(acc, 4),
        "macro_f1": round(macro_f1, 4),
        "cpu_latency_p50_ms": round(float(np.percentile(times_ms, 50)), 2),
        "cpu_latency_p95_ms": round(float(np.percentile(times_ms, 95)), 2),
        "per_class": {
            c: {
                "precision": round(report[c]["precision"], 4),
                "recall": round(report[c]["recall"], 4),
                "f1": round(report[c]["f1-score"], 4),
                "support": int(report[c]["support"]),
            }
            for c in class_names
        },
        "confusion_matrix": cm,
    }


def main():
    parser = argparse.ArgumentParser(description="Fine-tune and benchmark TactilePath YOLOv8n-cls")
    parser.add_argument("--data", default="dataset", help="Dataset directory containing train/val/test")
    parser.add_argument("--epochs", type=int, default=25)
    parser.add_argument("--imgsz", type=int, default=224)
    parser.add_argument("--batch", type=int, default=64)
    parser.add_argument("--device", default="0")
    parser.add_argument("--out-dir", default="artifacts")
    args = parser.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    model = YOLO("yolov8n-cls.pt")
    train_t0 = time.perf_counter()
    results = model.train(
        data=args.data,
        epochs=args.epochs,
        imgsz=args.imgsz,
        batch=args.batch,
        device=args.device,
        project="runs",
        name="tactilepath_cls",
        exist_ok=True,
        cos_lr=True,
        patience=8,
        hsv_h=0.015,
        hsv_s=0.4,
        hsv_v=0.35,
        fliplr=0.5,
        erasing=0.15,
        workers=4,
    )
    train_seconds = round(time.perf_counter() - train_t0, 1)

    best_pt = Path(results.save_dir) / "weights" / "best.pt"
    best_model = YOLO(str(best_pt))
    class_names = [best_model.names[i] for i in sorted(best_model.names.keys())]

    fp32_tmp = Path(best_model.export(format="onnx", imgsz=args.imgsz, opset=17, simplify=True))
    fp32_path = out_dir / "tactilepath-yolov8n-cls-fp32.onnx"
    fp32_tmp.replace(fp32_path)

    int8_path = out_dir / "tactilepath-yolov8n-cls-int8.onnx"
    quantize_dynamic(str(fp32_path), str(int8_path), weight_type=QuantType.QUInt8)

    test_dir = Path(args.data) / "test"
    print("\nEvaluating FP32 ONNX on held-out test split...")
    fp32_metrics = evaluate_onnx(fp32_path, test_dir, class_names, args.imgsz)
    print("Evaluating INT8 ONNX on held-out test split...")
    int8_metrics = evaluate_onnx(int8_path, test_dir, class_names, args.imgsz)

    (out_dir / "classes.json").write_text(
        json.dumps({"classes": class_names, "imgsz": args.imgsz}, indent=2),
        encoding="utf-8",
    )

    summary = {
        "base_model": "yolov8n-cls.pt",
        "epochs_configured": args.epochs,
        "imgsz": args.imgsz,
        "batch": args.batch,
        "train_seconds": train_seconds,
        "classes": class_names,
        "fp32_onnx": fp32_metrics,
        "int8_onnx": int8_metrics,
        "int8_accuracy_delta": round(int8_metrics["top1_accuracy"] - fp32_metrics["top1_accuracy"], 4),
    }
    (out_dir / "eval_report.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print("\n=== FINAL EVALUATION SUMMARY ===")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
