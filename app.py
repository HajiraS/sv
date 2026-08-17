import os
import json
import traceback
import gradio as gr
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

# Sort phrases by length (longest first)
sorted_phrases = sorted(dictionary.keys(), key=lambda x: len(x.split()), reverse=True)

# Words to remove (common English words not used in ISL)
STOP_WORDS = {
    "AM", "IS", "ARE", "WAS", "WERE", "BE", "BEEN", "BEING",
    "A", "AN", "THE", "TO", "FOR", "OF", "IN", "ON", "AT", "BY",
    "WITH", "FROM", "AND", "OR", "BUT", "SO", "IF", "THEN",
    "THIS", "THAT", "THESE", "THOSE", "MY", "YOUR", "HIS", "HER", "ITS", "OUR", "THEIR",
    "DO", "DOES", "DID", "WILL", "WOULD", "CAN", "COULD", "SHOULD", "MAY", "MIGHT",
    "HAVE", "HAS", "HAD", "HAVING"
}

# Time-related words (should come first in ISL)
TIME_WORDS = {
    "TODAY", "TOMORROW", "YESTERDAY", "MORNING", "AFTERNOON", "EVENING", "NIGHT",
    "SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY",
    "WEEK", "MONTH", "YEAR", "HOUR", "MINUTE", "SECOND", "TIME",
    "GOOD MORNING", "GOOD AFTERNOON", "GOOD EVENING", "GOOD NIGHT"
}


def english_to_isl_gloss(text):
    """Convert English sentence to simplified ISL-style gloss"""
    text = text.upper().replace(",", "").replace(".", "").replace("?", "").replace("!", "").replace("'", "")
    
    # First protect multi-word phrases
    protected = {}
    temp_text = text
    for i, phrase in enumerate(sorted_phrases):
        if phrase in temp_text:
            placeholder = f"PHRASE{i}"
            protected[placeholder] = phrase
            temp_text = temp_text.replace(phrase, placeholder)

    words = temp_text.split()
    
    # Remove stop words
    cleaned = []
    for w in words:
        if w in protected:
            cleaned.append(protected[w])
        elif w not in STOP_WORDS:
            cleaned.append(w)

    # Move time-related words to the front
    time_part = []
    other_part = []
    
    for w in cleaned:
        if w in TIME_WORDS or any(tw in w for tw in TIME_WORDS):
            time_part.append(w)
        else:
            other_part.append(w)

    final_gloss = time_part + other_part
    return final_gloss


def text_to_isl(text):
    try:
        if not text or not text.strip():
            return None, "Please enter some text."

        # Step 1: Convert to ISL Gloss
        gloss_words = english_to_isl_gloss(text)
        
        found_words = []
        missing_words = []
        clips = []
        used = set()

        # Step 2: Match phrases and words from gloss
        remaining = " ".join(gloss_words)

        for phrase in sorted_phrases:
            if phrase in remaining and phrase not in used:
                video_path = os.path.join(DICT_DIR, dictionary[phrase])
                if os.path.exists(video_path):
                    clip = VideoFileClip(video_path)
                    clips.append(clip)
                    found_words.append(phrase)
                    used.add(phrase)
                    remaining = remaining.replace(phrase, " ", 1)

        # Remaining single words
        for word in remaining.split():
            word = word.strip()
            if not word or word in used:
                continue
            if word in dictionary:
                video_path = os.path.join(DICT_DIR, dictionary[word])
                if os.path.exists(video_path):
                    clip = VideoFileClip(video_path)
                    clips.append(clip)
                    found_words.append(word)
                else:
                    missing_words.append(word)
            else:
                missing_words.append(word)

        if not clips:
            return None, f"No matching signs found.\nGloss: {' '.join(gloss_words)}\nMissing: {', '.join(missing_words)}"

        # Add pauses
        final_clips = []
        for i, clip in enumerate(clips):
            final_clips.append(clip)
            if i < len(clips) - 1:
                pause = ColorClip(size=clip.size, color=(0, 0, 0), duration=0.4)
                final_clips.append(pause)

        final_video = concatenate_videoclips(final_clips, method="compose")
        
        output_path = os.path.join(OUTPUT_DIR, "output.mp4")
        final_video.write_videofile(
            output_path,
            codec="libx264",
            audio=False,
            logger=None
        )

        final_video.close()
        for clip in clips:
            clip.close()

        status = f"ISL Gloss: {' '.join(gloss_words)}\n\nFound: {', '.join(found_words)}"
        if missing_words:
            status += f"\nMissing: {', '.join(missing_words)}"

        return output_path, status

    except Exception as e:
        error_msg = f"Error occurred:\n{str(e)}\n\n{traceback.format_exc()}"
        print(error_msg)
        return None, error_msg


# ========== UI ==========
with gr.Blocks(title="Text to Indian Sign Language") as demo:
    
    gr.Markdown("# Text to Indian Sign Language Converter")
    gr.Markdown("Type any English sentence. The system will convert it into ISL-style gloss and generate the video.")

    with gr.Row():
        with gr.Column(scale=2):
            input_text = gr.Textbox(
                label="Enter English Text",
                placeholder="Example: I am going tomorrow / How are you / Good Morning",
                lines=3
            )
            submit_btn = gr.Button("Generate ISL Video", variant="primary", size="lg")
            status_box = gr.Textbox(label="Status / Gloss", lines=5, interactive=False)

        with gr.Column(scale=3):
            output_video = gr.Video(label="Generated ISL Video", height=400)

    gr.Markdown("### Available Words & Phrases (Sample)")
    gr.Markdown(", ".join(sorted(list(dictionary.keys())[:40])) + " ...")

    submit_btn.click(
        fn=text_to_isl,
        inputs=input_text,
        outputs=[output_video, status_box]
    )

# Launch
demo.launch(
    inbrowser=True,
    allowed_paths=[r"D:\Text_to_ISL\output_videos"]
)