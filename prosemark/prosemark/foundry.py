"""Call a model that is deployed in a Microsoft Foundry project."""
from __future__ import annotations

from typing import Callable

import openai
from azure.ai.projects import AIProjectClient
from azure.core.exceptions import AzureError
from azure.identity import DefaultAzureCredential

from .review import ReviewError


def client(endpoint: str, model: str, timeout: float = 180) -> Callable[[str], str]:
    """Return a function for `review`. `model` is the name of the deployment."""
    project = AIProjectClient(endpoint=endpoint, credential=DefaultAzureCredential())
    # The OpenAI client retries rate limits, server errors and connection errors itself.
    chat = project.get_openai_client(timeout=timeout, max_retries=4).chat.completions

    def ask(text: str) -> str:
        # These messages contain no part of the response, because it could quote the text.
        try:
            answer = chat.create(model=model, messages=[{"role": "user", "content": text}])
        except openai.APIStatusError as e:
            raise ReviewError(f"Foundry returned {e.status_code} ({e.code or 'no error code'}).") from e
        except openai.APIConnectionError as e:
            raise ReviewError("Cannot reach Foundry.") from e
        except AzureError as e:
            raise ReviewError("Cannot sign in to Azure. Check the identity of this service.") from e
        if not answer.choices:
            raise ReviewError("Foundry did not return an answer.")
        return answer.choices[0].message.content or ""

    return ask
