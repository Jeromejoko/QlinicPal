-- QlinicPal: send a receipt on WhatsApp by hand (04.12 extension). Spec: docs/feature-specs/04.12-receipt-on-whatsapp.md
-- The text is built in the browser and opened with wa.me on the clinic's own WhatsApp; nothing is sent from here and
-- no text or number is stored. This adds the numbers to fill in, and an audit record of each sending.

-- Replaced from 20270120000001: adds 'contact' (numbers and language to send the receipt to). Unchanged otherwise.
create or replace function public.get_receipt(p_organization_id uuid, p_receipt_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_receipt public.receipts;
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'receipt.print') or private.can_view_billing(p_organization_id)) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_receipt from public.receipts r where r.organization_id = p_organization_id and r.id = p_receipt_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_receipt.facility_id);
  return jsonb_build_object(
    'id', v_receipt.id, 'receipt_number', v_receipt.receipt_number, 'currency', v_receipt.currency,
    'total_minor', v_receipt.total_minor, 'received_at', v_receipt.received_at,
    'received_by', (select pr.full_name from public.profiles pr where pr.id = v_receipt.received_by),
    'reversed_at', (select rr.reversed_at from public.receipt_reversals rr where rr.receipt_id = v_receipt.id),
    'clinic', (select jsonb_build_object('name', o.name, 'logo_path', o.logo_path) from public.organizations o
               where o.id = p_organization_id),
    'site', (select jsonb_build_object('name', f.name, 'address', f.address, 'phone', f.phone, 'timezone', f.timezone)
             from public.facilities f where f.id = v_receipt.facility_id),
    'patient', (select jsonb_build_object('patient_number', p.patient_number, 'family_name', p.family_name,
                  'given_names', p.given_names) from public.patients p where p.id = v_receipt.patient_id),
    'counter_sale', v_receipt.patient_id is null,
    'buyer_name', (select i.buyer_name from public.payments pm join public.payment_allocations a on a.payment_id = pm.id
                   join public.invoices i on i.id = a.invoice_id
                   where pm.receipt_id = v_receipt.id and i.kind = 'counter' limit 1),
    -- The WhatsApp number counts only while the patient agrees to messages; else the main phone; for a counter
    -- sale, the buyer's phone. Language: the patient's message language, else their preferred one.
    'contact', case when v_receipt.patient_id is not null then
        (select jsonb_build_object(
           'whatsapp_phone', case when p.message_consent = 'yes' then p.whatsapp_phone end,
           'phone', p.phone_primary,
           'language', coalesce(p.message_language, p.preferred_language))
         from public.patients p where p.organization_id = p_organization_id and p.id = v_receipt.patient_id)
      else jsonb_build_object('whatsapp_phone', null, 'language', null,
        'phone', (select i.buyer_phone from public.payments pm join public.payment_allocations a on a.payment_id = pm.id
                  join public.invoices i on i.id = a.invoice_id
                  where pm.receipt_id = v_receipt.id and i.kind = 'counter' limit 1))
      end,
    'parts', (select jsonb_agg(jsonb_build_object('method', pm.method, 'provider', pm.provider, 'reference', pm.reference,
                'amount_minor', pm.amount_minor) order by pm.position)
              from public.payments pm where pm.receipt_id = v_receipt.id),
    'invoices', (select jsonb_agg(private.invoice_json(x.invoice_id) || jsonb_build_object('paid_now_minor', x.amount))
                 from (select a.invoice_id, sum(a.amount_minor) as amount
                       from public.payment_allocations a join public.payments pm on pm.id = a.payment_id
                       where pm.receipt_id = v_receipt.id group by a.invoice_id) x));
end $$;

-- Records that a receipt was opened in WhatsApp to be sent (rules 4 and 6). Never the number or the text: only the
-- channel and whether the number was the one on file.
create function public.record_receipt_shared(p_organization_id uuid, p_receipt_id uuid, p_channel text,
  p_number_on_file boolean, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'id', p_receipt_id, 'channel', p_channel,
    'on_file', p_number_on_file);
  v_existing jsonb;
  v_receipt public.receipts;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('record_receipt_shared', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'receipt.print');
  select * into v_receipt from public.receipts r where r.organization_id = p_organization_id and r.id = p_receipt_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_receipt.facility_id);
  if p_channel is distinct from 'whatsapp' or p_number_on_file is null then raise exception 'INVALID_REQUEST'; end if;
  if exists (select 1 from public.receipt_reversals rr where rr.receipt_id = v_receipt.id) then
    raise exception 'CONFLICT';
  end if;
  perform private.write_audit(p_organization_id, v_receipt.facility_id, 'receipt.shared', 'receipt', v_receipt.id,
    jsonb_build_object('channel', p_channel, 'number_on_file', p_number_on_file));
  v_response := jsonb_build_object('id', v_receipt.id, 'shared', true);
  perform private.idempotency_store('record_receipt_shared', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

revoke execute on function public.record_receipt_shared(uuid, uuid, text, boolean, text) from public, anon;
grant execute on function public.record_receipt_shared(uuid, uuid, text, boolean, text) to authenticated;
