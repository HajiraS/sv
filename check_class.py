import json
import pandas as pd
from datasets import load_dataset

ds = load_dataset("ai4bharat/INCLUDE")
print(ds)

meta = ds["train"].to_pandas()
meta["clean_label"] = meta["label"].str.split(". ", n=1).str[1]

counts = meta.groupby("clean_label").size()
print("Total classes in metadata:", len(counts))
print("Classes with fewer than 6 videos:", counts[counts < 6].to_dict())

candidates = sorted(counts[counts >= 6].index)
print("Classes with 6 or more videos:", len(candidates))

with open("class_names_candidate.json", "w", encoding="utf-8") as f:
    json.dump(candidates, f, ensure_ascii=False, indent=2)
print("Saved class_names_candidate.json")
