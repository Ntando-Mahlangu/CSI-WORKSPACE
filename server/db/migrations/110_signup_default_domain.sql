-- Open self sign-up for CSI's own email domain (administrator approval still required for every account),
-- but only where no administrator has chosen sign-up settings yet.
UPDATE settings SET value = '["changescienceteam.com"]'
 WHERE key = 'signup.allowed_domains' AND value = '[]' AND updated_by IS NULL;
