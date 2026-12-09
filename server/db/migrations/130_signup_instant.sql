-- Let CSI staff sign in straight after creating an account (no administrator approval),
-- unless an administrator has already chosen a sign-up mode.
UPDATE settings SET value = '"instant"' WHERE key = 'signup.mode' AND value = '"approval"' AND updated_by IS NULL;
