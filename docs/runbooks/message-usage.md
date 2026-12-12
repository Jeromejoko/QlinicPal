# Monthly message count per clinic (11.03)

QlinicPal pays Meta per message once automatic sending starts (part 4). To follow the cost, read the number of
messages each clinic sent in a month. The count holds no patient data: clinic, and numbers per sender.

1. Supabase dashboard → **SQL editor** (signed in as a QlinicPal administrator; the editor uses the service role).
2. Run, with any date of the month wanted:
   ```sql
   select jsonb_pretty(public.message_usage_summary(date '2027-03-01'));
   ```
3. Each line gives, for that month (UTC):
   - `platform`: WhatsApp messages sent automatically from the QlinicPal number (paid by QlinicPal);
   - `clinic_sender`: sent automatically from the clinic's own number (paid on the clinic's own Meta account);
   - `manual`: sent by staff from the clinic's phone (free for QlinicPal);
   - `called`: patients called by reception.

Nobody signed in to the app can run it, whatever their role (`tests/db/message-sending.test.ts`).
