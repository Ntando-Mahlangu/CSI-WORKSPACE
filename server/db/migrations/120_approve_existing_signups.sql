-- One-time: approve every self-registered account that was waiting at the time this ran,
-- so people who already signed up can sign in. New sign-ups after this still need administrator approval.
UPDATE users
   SET active = 1,
       signup_status = 'approved',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE signup_status IN ('pending_approval', 'pending_verification');
