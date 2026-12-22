"""Download and organize Project Sidewalk Hugging Face datasets for YOLOv8n-cls fine-tuning.

Preserves official train/validation/test splits to prevent data leakage.
Classes:
  - curb_ramp_missing    (nocurbramp: label == 0 'correct')
  - sidewalk_obstruction (obstacle: label == 0 'correct')
  - surface_heave        (surfaceproblem: label == 0 'correct')
  - accessible_curb_ramp (curbramp: label == 0 'correct' — valid ramp, non-hazard)
  - clear_sidewalk       (balanced sample of label == 1 'incorrect' non-hazard crops)
"""

import argparse
import json
import random
from pathlib import Path
from datasets import load_dataset

DATASETS = {
    "curb_ramp_missing": "projectsidewalk/sidewalk-validator-ai-dataset-nocurbramp",
    "sidewalk_obstruction": "projectsidewalk/sidewalk-validator-ai-dataset-obstacle",
    "surface_heave": "projectsidewalk/sidewalk-validator-ai-dataset-surfaceproblem",
    "accessible_curb_ramp": "projectsidewalk/sidewalk-validator-ai-dataset-curbramp",
}

SPLIT_MAP = {
    "train": "train",
    "validation": "val",
    "test": "test",
}


def save_image(img, path: Path) -> None:
    if img.mode != "RGB":
        img = img.convert("RGB")
    img.save(path, format="JPEG", quality=92)


def main():
    parser = argparse.ArgumentParser(description="Build TactilePath 5-class Project Sidewalk dataset")
    parser.add_argument("--out-dir", default="dataset", help="Output root directory")
    parser.add_argument("--max-train-per-class", type=int, default=2000, help="Cap per class in train split for balance")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    rng = random.Random(args.seed)
    out_root = Path(args.out_dir)
    stats: dict[str, dict[str, int]] = {"train": {}, "val": {}, "test": {}}

    # Store candidate clear_sidewalk negative samples per split so we sample evenly across sources
    neg_pool: dict[str, list[tuple[str, int, object]]] = {"train": [], "val": [], "test": []}

    for cls_name, hf_id in DATASETS.items():
        print(f"Loading {hf_id} (Parquet) -> {cls_name}...")
        ds = load_dataset(hf_id, revision="refs/convert/parquet")

        for hf_split, yolo_split in SPLIT_MAP.items():
            split_ds = ds[hf_split]
            pos_indices = [i for i, lbl in enumerate(split_ds["label"]) if lbl == 0]
            neg_indices = [i for i, lbl in enumerate(split_ds["label"]) if lbl == 1]

            if yolo_split == "train" and len(pos_indices) > args.max_train_per_class:
                rng.shuffle(pos_indices)
                pos_indices = pos_indices[: args.max_train_per_class]

            cls_dir = out_root / yolo_split / cls_name
            cls_dir.mkdir(parents=True, exist_ok=True)

            for count, idx in enumerate(pos_indices):
                img = split_ds[idx]["image"]
                save_image(img, cls_dir / f"{cls_name}_{count:05d}.jpg")

            stats[yolo_split][cls_name] = len(pos_indices)
            print(f"  {yolo_split}/{cls_name}: {len(pos_indices)} images")

            # Collect negatives from the 3 hazard datasets for clear_sidewalk
            if cls_name != "accessible_curb_ramp":
                rng.shuffle(neg_indices)
                limit = (args.max_train_per_class // 3) + 100 if yolo_split == "train" else 200
                for idx in neg_indices[:limit]:
                    neg_pool[yolo_split].append((cls_name, idx, split_ds[idx]["image"]))

    # Save balanced clear_sidewalk class for train / val / test
    neg_targets = {"train": args.max_train_per_class, "val": 450, "test": 450}
    for yolo_split, pool_items in neg_pool.items():
        rng.shuffle(pool_items)
        chosen = pool_items[: neg_targets[yolo_split]]
        cls_dir = out_root / yolo_split / "clear_sidewalk"
        cls_dir.mkdir(parents=True, exist_ok=True)
        for count, (src_cls, _, img) in enumerate(chosen):
            save_image(img, cls_dir / f"clear_{src_cls}_{count:05d}.jpg")
        stats[yolo_split]["clear_sidewalk"] = len(chosen)
        print(f"  {yolo_split}/clear_sidewalk: {len(chosen)} images")

    summary_path = out_root / "dataset_stats.json"
    summary_path.write_text(json.dumps(stats, indent=2), encoding="utf-8")
    print("\nDataset ready! Summary:")
    print(json.dumps(stats, indent=2))


if __name__ == "__main__":
    main()
