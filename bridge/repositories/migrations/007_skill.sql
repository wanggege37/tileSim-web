CREATE TABLE tilesim_skill_devices (
    device_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES tilesim_users,
    origin text NOT NULL,
    issued_at timestamptz NOT NULL DEFAULT now(),
    ticket bytea UNIQUE CHECK (octet_length(ticket)=32),
    public_key bytea UNIQUE CHECK (octet_length(public_key)=32),
    agent text,
    activated_at timestamptz,
    CHECK ((ticket IS NULL) = (public_key IS NOT NULL))
);
CREATE INDEX tilesim_skill_owner ON tilesim_skill_devices(user_id);
CREATE TABLE tilesim_skill_requests (
    device_id uuid REFERENCES tilesim_skill_devices ON DELETE CASCADE,
    nonce uuid NOT NULL,
    at_time timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(device_id, nonce)
);
CREATE INDEX tilesim_skill_request_expiry ON tilesim_skill_requests(at_time);
