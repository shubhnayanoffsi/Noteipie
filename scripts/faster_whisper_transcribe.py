#!/usr/bin/env python3
"""
Automated Faster-Whisper Video/Audio Transcription Script (No Cloud LLM).
1. Extracts 16kHz mono PCM audio via FFmpeg/FFprobe.
2. Uses Faster-Whisper (CTranslate2 int8) when installed in the Python environment.
3. Outputs structured timestamped JSON cues and reports real status/errors without fake placeholder strings.
"""

import argparse
import json
import os
import subprocess
import sys
import tempfile


def format_timestamp(total_seconds: float) -> str:
    s = max(0, int(total_seconds))
    hrs = s // 3600
    mins = (s % 3600) // 60
    secs = s % 60
    if hrs > 0:
        return f"{hrs:02d}:{mins:02d}:{secs:02d}"
    return f"{mins:02d}:{secs:02d}"


def probe_media(input_path: str) -> dict:
    try:
        res = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration:stream=index,codec_type,codec_name",
                "-of",
                "json",
                input_path,
            ],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        data = json.loads(res.stdout or "{}")
        streams = data.get("streams", [])
        has_audio = any(s.get("codec_type") == "audio" for s in streams)
        dur = float(data.get("format", {}).get("duration", 0.0) or 0.0)
        return {"has_audio": has_audio, "duration": dur}
    except Exception as exc:
        return {"has_audio": False, "duration": 0.0, "probe_error": str(exc)}


def extract_wav_16k(input_path: str, wav_path: str) -> tuple[bool, str | None]:
    try:
        res = subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-loglevel",
                "error",
                "-i",
                input_path,
                "-vn",
                "-acodec",
                "pcm_s16le",
                "-ar",
                "16000",
                "-ac",
                "1",
                wav_path,
            ],
            capture_output=True,
            text=True,
            timeout=600,
            check=False,
        )
        ok = res.returncode == 0 and os.path.exists(wav_path) and os.path.getsize(wav_path) > 100
        err_msg = (res.stderr or "").strip() if not ok else None
        return ok, err_msg
    except Exception as exc:
        return False, str(exc)


def transcribe_with_faster_whisper(
    wav_path: str, model_size: str
) -> tuple[list[dict] | None, str, str | None]:
    try:
        from faster_whisper import WhisperModel  # type: ignore
    except ImportError:
        return (
            None,
            "en",
            "faster-whisper package is not installed in the Python environment; proceeding with visual frame extraction.",
        )

    try:
        model = WhisperModel(model_size, device="cpu", compute_type="int8")
        segments, info = model.transcribe(
            wav_path,
            beam_size=5,
            vad_filter=True,
            vad_parameters=dict(min_silence_duration_ms=500),
        )
        cues = []
        for seg in segments:
            text = (seg.text or "").strip()
            if not text:
                continue
            start_sec = round(float(seg.start), 2)
            end_sec = round(float(seg.end), 2)
            dur_sec = round(max(0.1, end_sec - start_sec), 2)
            cues.append(
                {
                    "start": start_sec,
                    "end": end_sec,
                    "duration": dur_sec,
                    "timestamp": format_timestamp(start_sec),
                    "text": text,
                }
            )
        lang = getattr(info, "language", "en") or "en"
        note = None if len(cues) > 0 else "No spoken words detected in audio track."
        return cues, lang, note
    except Exception as exc:
        return None, "en", f"Faster-Whisper runtime error: {exc}"


def write_and_print(payload: dict, output_path: str | None) -> None:
    if output_path:
        with open(output_path, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
    print(json.dumps(payload))


def main() -> int:
    parser = argparse.ArgumentParser(description="Faster-Whisper transcription script")
    parser.add_argument("--input", required=True, help="Path to input video or audio file")
    parser.add_argument("--output", required=False, help="Optional path to output JSON file")
    parser.add_argument("--model", default="base", help="Faster-Whisper model size")
    args = parser.parse_args()

    input_path = args.input
    if not os.path.exists(input_path):
        payload = {"success": False, "error": f"Input file not found: {input_path}", "cues": []}
        write_and_print(payload, args.output)
        return 1

    info = probe_media(input_path)
    if not info["has_audio"]:
        payload = {
            "success": True,
            "language": "none",
            "cues": [],
            "note": info.get("probe_error") or "No audio stream detected in media file.",
        }
        write_and_print(payload, args.output)
        return 0

    with tempfile.TemporaryDirectory(prefix="fw_audio_") as tmp_dir:
        wav_path = os.path.join(tmp_dir, "audio_16k.wav")
        ok, wav_err = extract_wav_16k(input_path, wav_path)
        if not ok:
            payload = {
                "success": True,
                "language": "none",
                "cues": [],
                "note": wav_err or "Could not extract valid audio track from media file.",
            }
            write_and_print(payload, args.output)
            return 0

        cues, lang, note = transcribe_with_faster_whisper(wav_path, args.model)
        payload = {
            "success": True,
            "fasterWhisperAvailable": cues is not None,
            "language": lang,
            "cues": cues if cues is not None else [],
            "note": note,
        }
        write_and_print(payload, args.output)
        return 0


if __name__ == "__main__":
    sys.exit(main())
