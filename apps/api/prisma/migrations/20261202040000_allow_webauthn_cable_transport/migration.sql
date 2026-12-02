ALTER TABLE "platform_webauthn_credentials"
  DROP CONSTRAINT "platform_webauthn_credentials_transports_check";

ALTER TABLE "platform_webauthn_credentials"
  ADD CONSTRAINT "platform_webauthn_credentials_transports_check"
  CHECK (
    "transports" <@ ARRAY['usb', 'nfc', 'ble', 'internal', 'hybrid', 'cable', 'smart-card']::TEXT[]
  );
