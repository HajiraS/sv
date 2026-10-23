# SignVerse

**Real-time Indian Sign Language (ISL) → Text → Speech Translator**

SignVerse turns live hand signs into natural language sentences and spoken audio across 10 Indian languages — powered by computer vision, LLMs, and low-latency WebSockets.

[![Python](https://img.shields.io/badge/Python-3.10+-blue?logo=python&logoColor=white)](https://python.org)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.100+-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](https://react.dev)
[![YOLOv8](https://img.shields.io/badge/YOLOv8-ONNX-00FFFF?logo=ultralytics)](https://docs.ultralytics.com)
[![Groq](https://img.shields.io/badge/Groq-Llama%203.3-f55036)](https://groq.com)



## Overview

SignVerse bridges the communication gap for the Deaf and hard-of-hearing community by providing:

- **Real-time ISL recognition** from a webcam feed
- **Stable gesture-to-word conversion** using temporal majority voting
- **Natural sentence generation** via LLM (Groq Llama 3.3)
- **Multilingual text-to-speech** (English + 9 Indian languages)
- Clean, production-ready dark UI with live confidence, latency, and history



## Architecture

```mermaid
flowchart TB
    subgraph Client["🖥️ Frontend (React + Vite)"]
        CAM[Webcam Stream]
        CANVAS[Canvas Frame Capture<br/>every 500 ms]
        UI[Translation Studio UI]
        AUDIO[Audio Player]
        VOTE[Majority Vote Buffer<br/>window = 5]
    end

    subgraph Server["⚡ Backend (FastAPI + WebSocket)"]
        WS[/ws endpoint/]
        DECODE[Base64 → PIL → NumPy]
        YOLO[YOLOv8 Classification<br/>best.onnx]
        SENT[Sentence Builder<br/>Groq Llama-3.3-70B]
        TTS[Edge-TTS<br/>Neural Voices]
    end

    CAM --> CANVAS
    CANVAS -->|JSON {type: frame, data: dataURL}| WS
    WS --> DECODE --> YOLO
    YOLO -->|prediction + confidence| WS
    WS -->|prediction| VOTE
    VOTE -->|stable word| UI

    UI -->|{type: get_sentence, words, language}| WS
    WS --> SENT
    SENT -->|natural sentence| UI

    UI -->|{type: get_speech, text, language}| WS
    WS --> TTS
    TTS -->|audio base64| AUDIO
High-level Data Flow




