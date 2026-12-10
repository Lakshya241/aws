import os
from dotenv import load_dotenv

load_dotenv()

# Determine which LLM provider to use ("gemini" uses Gemini API when key is set, else falls back to local LLM).
LLM_PROVIDER = os.getenv("LLM_PROVIDER", "gemini").lower()

if LLM_PROVIDER == "gemini":
    from app.llm_service_gemini import build_prompt, generate_response
elif LLM_PROVIDER == "local":
    from app.llm_service_local import build_prompt, generate_response
elif LLM_PROVIDER == "anthropic":
    from app.llm_service_anthropic import build_prompt, generate_response
elif LLM_PROVIDER == "openai":
    from app.llm_service_openai import build_prompt, generate_response
elif LLM_PROVIDER == "bedrock":
    from app.llm_service_bedrock import build_prompt, generate_response
else:
    from app.llm_service_gemini import build_prompt, generate_response

__all__ = ["LLM_PROVIDER", "build_prompt", "generate_response"]
