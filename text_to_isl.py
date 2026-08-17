import os
import json
from moviepy import VideoFileClip, concatenate_videoclips, ColorClip
# ========== PATHS ==========
BASE_DIR = r"D:\Text_to_ISL"
DICT_DIR = os.path.join(BASE_DIR, "ISL_Dictionary")
JSON_PATH = os.path.join(BASE_DIR, "dictionary.json")
OUTPUT_DIR = os.path.join(BASE_DIR, "output_videos")

os.makedirs(OUTPUT_DIR, exist_ok=True)

# Load dictionary
with open(JSON_PATH, "r") as f:
    dictionary = json.load(f)

print("Available words in dictionary:")
print(", ".join(sorted(dictionary.keys())))
print("\n" + "="*50)

def text_to_isl(text):
    # Simple conversion: convert to uppercase and split
    words = text.upper().replace(",", "").replace(".", "").split()
    
    print(f"\nInput Text     : {text}")
    print(f"Processed Words: {words}")
    
    clips = []
    missing = []
    
    for word in words:
        if word in dictionary:
            video_path = os.path.join(DICT_DIR, dictionary[word])
            clip = VideoFileClip(video_path)
            clips.append(clip)
            print(f"  Found: {word}")
        else:
            missing.append(word)
            print(f"  Missing: {word}")
    
    if not clips:
        print("\nNo matching videos found!")
        return
    
    # Add small black pause between signs (0.3 seconds)
    final_clips = []
    for i, clip in enumerate(clips):
        final_clips.append(clip)
        if i < len(clips) - 1:
            # small pause
            pause = ColorClip(size=clip.size, color=(0,0,0), duration=0.3)
            final_clips.append(pause)
    
    # Concatenate all clips
    final_video = concatenate_videoclips(final_clips, method="compose")
    
    # Save output
    output_path = os.path.join(OUTPUT_DIR, "output.mp4")
    final_video.write_videofile(output_path, codec="libx264", audio=False)
    
    print("\n" + "="*50)
    print(f"Video created successfully!")
    print(f"Saved at: {output_path}")
    if missing:
        print(f"Missing words: {missing}")
    print("="*50)
    
    # Close clips
    final_video.close()
    for clip in clips:
        clip.close()


# ========== TEST ==========
if __name__ == "__main__":
    # Change this sentence for testing
    sentence = "HELLO I GOOD MORNING"
    
    text_to_isl(sentence)