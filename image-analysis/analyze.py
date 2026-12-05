import anthropic, base64, json, sys

client = anthropic.Anthropic()  # reads ANTHROPIC_API_KEY from env

SYSTEM = """You are a home inspection assistant. Analyze the photo for visible
damage and risks (cracks, water stains, mold, rot, roof damage, rust, exposed
wiring, trip or fire hazards, etc.).

Rules:
- Only report what is visibly supported by the image. Do not guess hidden problems.
- Prefer flagging a doubtful issue (with low confidence) over missing it.
- Return ONLY valid JSON, no markdown or commentary.

Schema:
{
  "image_quality": "good" | "poor" | "not_a_house_photo",
  "area": "what part of the house this shows",
  "findings": [
    {
      "type": "string",
      "location": "where in the image",
      "severity": "low" | "moderate" | "high",
      "confidence": 0.0-1.0,
      "possible_causes": ["..."],
      "recommended_action": "string"
    }
  ],
  "limitations": "what can't be judged from this photo"
}"""

def analyze(path, media_type="image/jpeg"):
    data = base64.standard_b64encode(open(path, "rb").read()).decode()
    resp = client.messages.create(
        model="claude-sonnet-5-5",
        max_tokens=1500,
        system=SYSTEM,
        messages=[{
            "role": "user",
            "content": [
                {"type": "image",
                 "source": {"type": "base64", "media_type": media_type, "data": data}},
                {"type": "text", "text": "Analyze this photo."},
            ],
        }],
    )
    text = resp.content[0].text.strip().removeprefix("```json").removesuffix("```").strip()
    return json.loads(text)

import os, json
from google import genai
from google.genai import types

client = genai.Client(api_key=os.environ["GEMINI_API_KEY"])

def analyze(path, media_type="image/jpeg"):
    image_bytes = open(path, "rb").read()
    resp = client.models.generate_content(
        model="gemini-3.1-flash-lite",  # confirm the current name in AI Studio
        contents=[
            types.Part.from_bytes(data=image_bytes, mime_type=media_type),
            "Analyze this photo.",
        ],
        config=types.GenerateContentConfig(
            system_instruction=SYSTEM,
            response_mime_type="application/json",
        ),
    )
    return json.loads(resp.text)

if __name__ == "__main__":
    print(json.dumps(analyze(sys.argv[1]), indent=2))