from __future__ import annotations

from pydantic import BaseModel, Field


class UploadRequest(BaseModel):
    filename: str = Field(min_length=1, max_length=255)
    size: int = Field(ge=1, description="File size in bytes (re-checked against the stored object when attached)")
    content_type: str = Field(min_length=3, max_length=255)


class UploadTicket(BaseModel):
    bucket: str
    path: str
    token: str
    signed_url: str
    expires_in: int = Field(description="Seconds the signed upload URL stays valid")
    max_bytes: int
