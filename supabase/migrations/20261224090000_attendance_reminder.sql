-- Bell type for the month-end nudge: lessons with no attendance are left off
-- the drafts the invoice cron makes the next day.
ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN (
    'portal_cancel', 'invoice_paid', 'event_rsvp', 'welcome',
    'invoice_drafts_ready', 'family_intake', 'reschedule_request',
    'attendance_unmarked'
  ));
