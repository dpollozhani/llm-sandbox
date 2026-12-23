"""Find out who is calling: either one shared key, or an Entra ID token with an app role."""
from __future__ import annotations

import hmac
import os
from typing import Callable, Mapping

import jwt

KEY_HEADER = "X-API-Key"
ROLE = "Prosemark.User"
LOGIN = "https://login.microsoftonline.com"

Authenticate = Callable[[Mapping[str, str]], str]  # request headers -> id of the caller


class AuthError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status, self.detail = status, detail


def shared_key(key: str) -> Authenticate:
    def authenticate(headers: Mapping[str, str]) -> str:
        if not hmac.compare_digest(headers.get(KEY_HEADER, "").encode(), key.encode()):
            raise AuthError(401, f"Missing or wrong {KEY_HEADER}.")
        return "shared-key"

    return authenticate


def entra(tenant: str, client: str) -> Authenticate:
    """Accept version 2.0 access tokens that this tenant issued for this app registration."""
    keys = jwt.PyJWKClient(f"{LOGIN}/{tenant}/discovery/v2.0/keys", timeout=10)

    def authenticate(headers: Mapping[str, str]) -> str:
        scheme, _, token = headers.get("Authorization", "").partition(" ")
        if scheme.lower() != "bearer" or not token:
            raise AuthError(401, "Send an Entra ID access token as a bearer token.")
        try:
            claims = jwt.decode(
                token, keys.get_signing_key_from_jwt(token).key, algorithms=["RS256"],
                audience=client, issuer=f"{LOGIN}/{tenant}/v2.0",
                options={"require": ["exp", "aud", "iss", "oid"]},
            )
        except jwt.PyJWKClientConnectionError as e:
            raise AuthError(503, "Cannot get the signing keys of Entra ID. Try again later.") from e
        except jwt.PyJWTError as e:
            raise AuthError(401, f"The token is not valid ({type(e).__name__}).") from e
        if ROLE not in (claims.get("roles") or []):
            raise AuthError(403, f"The caller does not have the app role {ROLE}.")
        return claims["oid"]

    return authenticate


def from_environment() -> Authenticate:
    key = os.environ.get("PROSEMARK_SERVICE_KEY")
    tenant, client = os.environ.get("ENTRA_TENANT_ID"), os.environ.get("ENTRA_CLIENT_ID")
    if key and not tenant and not client:
        return shared_key(key)
    if tenant and client and not key:
        return entra(tenant, client)
    raise RuntimeError("Set either PROSEMARK_SERVICE_KEY, or both ENTRA_TENANT_ID and ENTRA_CLIENT_ID.")
