"""Export trained YOLOv8n weights to FP32 and INT8-quantized ONNX for onnxruntime-web."""

import argparse
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description="Export YOLOv8n to INT8 ONNX for browser inference")
    parser.add_argument("--weights", required=True, help="Path to trained best.pt")
    parser.add_argument("--imgsz", type=int, default=416)
    parser.add_argument("--out-dir", default="apps/web/public/models")
    args = parser.parse_args()

    from ultralytics import YOLO
    from onnxruntime.quantization import QuantType, quantize_dynamic

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    model = YOLO(args.weights)
    fp32_tmp = Path(model.export(format="onnx", imgsz=args.imgsz, opset=17, simplify=True))
    fp32_out = out_dir / "tactilepath-yolov8n-fp32.onnx"
    fp32_tmp.replace(fp32_out)

    int8_out = out_dir / "tactilepath-yolov8n-int8.onnx"
    quantize_dynamic(str(fp32_out), str(int8_out), weight_type=QuantType.QUInt8)

    print(f"FP32 ONNX: {fp32_out} ({fp32_out.stat().st_size / 1e6:.2f} MB)")
    print(f"INT8 ONNX: {int8_out} ({int8_out.stat().st_size / 1e6:.2f} MB)")


if __name__ == "__main__":
    main()
