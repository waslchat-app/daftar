# Daftar (دفتر الناس)

Private people & contacts book with photos. Arabic RTL, VX3-style black/red UI, mobile-first.

- Email/password signup; new accounts wait for the owner's approval.
- Per-person records: name, multiple photos (first is the avatar), multiple labelled phones, emails, address, notes, tags, birthday, free-form extra fields.
- Search across name, phone, tag and notes; favourites; recently viewed; upcoming birthdays; duplicate-phone detection.
- Export/import everything (photos included) as one JSON file.
- Each user sees only their own people; the owner panel manages accounts, never content.
- Storage: Postgres (Neon) for accounts, people and photo bytes; falls back to local PGlite when DATABASE_URL is unset.
