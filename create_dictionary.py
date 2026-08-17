import os
import json
import shutil

# ========== PATHS ==========
# Change this if your path is different
BASE_DIR = r"D:\Text_to_ISL"
INCLUDE_DIR = os.path.join(BASE_DIR, "INCLUDE_Dataset")
DICT_DIR = os.path.join(BASE_DIR, "ISL_Dictionary")
JSON_PATH = os.path.join(BASE_DIR, "dictionary.json")

# Create dictionary folder if not exists
os.makedirs(DICT_DIR, exist_ok=True)

dictionary = {}

print("Starting dictionary creation...\n")

# Go through each category
for category in os.listdir(INCLUDE_DIR):
    category_path = os.path.join(INCLUDE_DIR, category)
    
    if not os.path.isdir(category_path):
        continue
        
    print(f"Processing category: {category}")
    
    # Go through each word folder
    for word_folder in os.listdir(category_path):
        word_path = os.path.join(category_path, word_folder)
        
        if not os.path.isdir(word_path):
            continue
        
        # Extract clean word name (remove number like "48. Hello" → "Hello")
        if ". " in word_folder:
            word_name = word_folder.split(". ", 1)[1].strip().upper()
        else:
            word_name = word_folder.strip().upper()
        
        # Find all .MOV files
        videos = [f for f in os.listdir(word_path) if f.lower().endswith(".mov")]
        
        if not videos:
            print(f"  No video found for: {word_name}")
            continue
        
        # Pick the first video
        selected_video = videos[0]
        source_video_path = os.path.join(word_path, selected_video)
        
        # New clean filename
        new_filename = f"{word_name}.mov"
        destination_path = os.path.join(DICT_DIR, new_filename)
        
        # Copy the video
        shutil.copy2(source_video_path, destination_path)
        
        # Add to dictionary
        dictionary[word_name] = new_filename
        
        print(f"  Added: {word_name}")

# Save dictionary as JSON
with open(JSON_PATH, "w") as f:
    json.dump(dictionary, f, indent=4)

print("\n=====================================")
print("Dictionary created successfully!")
print(f"Total words: {len(dictionary)}")
print(f"Videos saved in: {DICT_DIR}")
print(f"JSON file saved at: {JSON_PATH}")
print("=====================================")