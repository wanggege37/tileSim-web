GRANT SELECT, INSERT (user_id, origin, ticket), UPDATE (ticket, public_key, agent, activated_at), DELETE
    ON tilesim_skill_devices TO tilesim_http;
GRANT SELECT, INSERT (device_id, nonce), DELETE ON tilesim_skill_requests TO tilesim_http;
GRANT SELECT (user_id), DELETE ON tilesim_skill_devices TO tilesim_account_ops;
