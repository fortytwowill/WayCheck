-- auth_session.token holds the SHA-256 of the token in the browser's cookie, in
-- lower-case hex: the same value as hashSessionToken in
-- src/server/crypto/session-token.ts, so people who are signed in stay signed in.
-- A raw token has 32 characters. The condition leaves a row alone that is
-- already hashed, so running this again changes nothing.
UPDATE "auth_session" SET "token" = encode(sha256(convert_to("token", 'UTF8')), 'hex') WHERE "token" !~ '^[0-9a-f]{64}$';
