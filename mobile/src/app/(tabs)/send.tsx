import { useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { api, ApiError, newIdempotencyKey, type Customer, type Quote, type SavedRecipient, type Transaction } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import {
  Avatar, Button, Detail, Icon, EmptyState, ErrorNotice, Field, IconCircle, Notice, Row, Screen, Section, T, colors, formatAmount, money,
} from '@/components/ui';
import { weight } from '@/components/theme';

const AMOUNT = /^\d{1,14}(\.\d{1,6})?$/;
const E164 = /^\+[1-9]\d{7,14}$/;
/** The sender box takes a mobile number (digits, spaces, dashes) or a name. */
const LOOKS_LIKE_PHONE = /^\+?[\d\s-]+$/;

export default function Send() {
  const { branches, myBranches, activeBranchId } = useAuth();
  const sending = myBranches.find((b) => b.id === activeBranchId);
  const destinations = useMemo(() => branches.filter((b) => b.active && b.countryCode !== sending?.countryCode), [branches, sending]);

  const [senderQuery, setSenderQuery] = useState('');
  const [matches, setMatches] = useState<Customer[]>([]);
  const [sender, setSender] = useState<Customer | null>(null);
  const [newSenderName, setNewSenderName] = useState('');
  const [newSenderIdNumber, setNewSenderIdNumber] = useState('');
  const [notFound, setNotFound] = useState(false);

  const [receivingId, setReceivingId] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [recipientPhone, setRecipientPhone] = useState('');
  const [recipientsFor, setRecipientsFor] = useState<{ senderId: string; list: SavedRecipient[] } | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One key per transfer attempt: retrying after a network error cannot create a second transfer.
  const idemKey = useRef(newIdempotencyKey());

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await fn(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Something went wrong'); } finally { setBusy(false); }
  };

  // A known sender's previous recipients, so a repeat transfer is one tap.
  useEffect(() => {
    if (!sender) return;
    let live = true;
    api<{ recipients: SavedRecipient[] }>(`/api/customers/${sender.id}/recipients`)
      .then(({ recipients }) => { if (live) setRecipientsFor({ senderId: sender.id, list: recipients }); })
      .catch(() => undefined); // the list is a shortcut; typing the recipient still works without it
    return () => { live = false; };
  }, [sender]);
  // Only ever show the list fetched for the sender currently selected.
  const savedRecipients = sender && recipientsFor?.senderId === sender.id ? recipientsFor.list : [];

  const destinationIds = useMemo(() => new Set(destinations.map((b) => b.id)), [destinations]);
  const repeatTo = (r: SavedRecipient) => {
    setRecipientName(r.fullName);
    setRecipientPhone(r.phone);
    if (destinationIds.has(r.lastBranchId)) setReceivingId(r.lastBranchId);
    setQuote(null);
  };

  const query = senderQuery.trim();
  const byPhone = LOOKS_LIKE_PHONE.test(query);
  const senderPhone = query.replace(/[\s-]/g, '');
  const canSearch = byPhone ? E164.test(senderPhone) : query.length >= 2;

  const findSender = () => run(async () => {
    setMatches([]);
    if (byPhone) {
      const { customers } = await api<{ customers: Customer[] }>('/api/customers', { query: { phone: senderPhone } });
      setSender(customers[0] ?? null);
      setNotFound(customers.length === 0);
    } else {
      // Regular customers by name: the most frequent senders come first.
      const { customers } = await api<{ customers: Customer[] }>('/api/customers', { query: { name: query } });
      setMatches(customers);
      setNotFound(customers.length === 0);
    }
  });

  const choose = (c: Customer) => { setSender(c); setMatches([]); setNotFound(false); };

  const registerSender = () => run(async () => {
    const c = await api<Customer>('/api/customers', {
      body: {
        fullName: newSenderName.trim(), phone: senderPhone, countryCode: sending!.countryCode,
        ...(newSenderIdNumber.trim() ? { identification: { idType: 'NATIONAL_ID', idNumber: newSenderIdNumber.trim() } } : {}),
      },
    });
    setSender(c);
    setNotFound(false);
  });

  const getQuote = () => run(async () => {
    setQuote(await api<Quote>('/api/transactions/quote', {
      body: { sendingBranchId: sending!.id, receivingBranchId: receivingId, sendAmount: amount.trim(), senderCustomerId: sender?.id },
    }));
  });

  const create = () => run(async () => {
    const tx = await api<Transaction>('/api/transactions', {
      idempotencyKey: idemKey.current,
      body: {
        sendingBranchId: sending!.id, receivingBranchId: receivingId, sendAmount: amount.trim(), senderCustomerId: sender!.id,
        recipient: { fullName: recipientName.trim(), phone: recipientPhone.trim() },
      },
    });
    idemKey.current = newIdempotencyKey();
    setQuote(null); setAmount(''); setRecipientName(''); setRecipientPhone(''); setSender(null); setSenderQuery(''); setMatches([]); setReceivingId(null);
    router.push(`/receive-cash/${tx.id}`);
  });

  if (!sending) {
    return <Screen title="New Transfer"><EmptyState icon="business-outline" title="No branch" message="You are not assigned to a branch yet." /></Screen>;
  }
  const destination = destinations.find((b) => b.id === receivingId);
  const ready = sender && receivingId && AMOUNT.test(amount.trim()) && recipientName.trim().length >= 2 && E164.test(recipientPhone.trim());

  return (
    <Screen title="New Transfer" eyebrow={`From ${sending.name}`}>
      <Section header="1 · Sender" inset={sender ? 68 : 16}
        footer={!sender ? 'Type a regular customer’s name, or a mobile number with the country code (for example +263…).' : undefined}>
        {sender ? (
          <Row leading={<Avatar name={sender.fullName} />} title={sender.fullName}
            subtitle={`${sender.phone}${sender.identification ? ` · ID ${sender.identification.idNumberMasked}` : ''}`}
            value={<Button title="Change" variant="tinted" compact onPress={() => setSender(null)} />} />
        ) : (
          <Field label="Name or mobile number" placeholder="Tendai Moyo or +263 77 123 4567" autoCorrect={false} value={senderQuery}
            onChangeText={(v) => { setSenderQuery(v); setNotFound(false); setMatches([]); }} onSubmitEditing={() => canSearch && void findSender()}
            returnKeyType="search"
            trailing={<Button title="Find" variant="tinted" compact icon="search" onPress={findSender} busy={busy} disabled={!canSearch} />} />
        )}
      </Section>

      {savedRecipients.length > 0 && (
        <Section header="Send again" inset={68}
          footer="Fills in the recipient and their branch. You can still change anything below.">
          {savedRecipients.map((r) => {
            const picked = r.phone === recipientPhone.trim() && r.lastBranchId === receivingId;
            return (
              <Row key={`${r.phone}:${r.countryCode}`} leading={<Avatar name={r.fullName} />} title={r.fullName}
                subtitle={`${r.lastBranchName} · ${r.phone}`} chevron={false}
                value={picked ? <Icon name="checkmark" color={colors.tint} /> : undefined}
                onPress={() => repeatTo(r)} />
            );
          })}
        </Section>
      )}

      {!sender && matches.length > 0 && (
        <Section header={matches.length === 1 ? '1 customer found' : `${matches.length} customers found`} inset={68}
          footer="Check the number with the customer before you continue.">
          {matches.map((c) => (
            <Row key={c.id} leading={<Avatar name={c.fullName} />} title={c.fullName}
              subtitle={`${c.phone} · ${c.sentTransfers ? `${c.sentTransfers} transfer${c.sentTransfers === 1 ? '' : 's'}` : 'No transfers yet'}`}
              onPress={() => choose(c)} />
          ))}
        </Section>
      )}

      {notFound && !sender && !byPhone && (
        <View style={{ marginHorizontal: 16, marginBottom: 24 }}>
          <Notice tone="info">No customer called “{query}”. Search by their mobile number to find or register them.</Notice>
        </View>
      )}

      {notFound && !sender && byPhone && (
        <Section header="New customer" footer="The ID number is stored securely; only the last digits are ever shown.">
          <Field label="Full name" placeholder="As on their ID" value={newSenderName} onChangeText={setNewSenderName} />
          <Field label="National ID number (optional)" autoCapitalize="characters" value={newSenderIdNumber} onChangeText={setNewSenderIdNumber} />
          <View style={{ padding: 12 }}>
            <Button title="Register Customer" icon="person-add" onPress={registerSender} busy={busy} disabled={newSenderName.trim().length < 2} />
          </View>
        </Section>
      )}

      <Section header="2 · Destination" inset={68}>
        {destinations.map((b) => (
          <Row key={b.id} leading={<IconCircle name="location" color={b.id === receivingId ? colors.tint : colors.gray} />}
            title={b.name} subtitle={`${b.code} · Pays out in ${b.currency}`} chevron={false}
            value={b.id === receivingId ? <Icon name="checkmark" color={colors.tint} /> : undefined}
            onPress={() => { setReceivingId(b.id); setQuote(null); }} />
        ))}
      </Section>

      <Section header="3 · Amount and recipient" footer="The recipient gets a payout code on WhatsApp.">
        <Field label={`Amount to send (${sending.currency})`} placeholder="0.00" keyboardType="decimal-pad" value={amount}
          onChangeText={(v) => { setAmount(v); setQuote(null); }} style={[{ fontSize: 28, lineHeight: 34 }, weight('semibold')]} />
        <Field label="Recipient full name" value={recipientName} onChangeText={setRecipientName} />
        <Field label="Recipient WhatsApp number" placeholder="+260 97 123 4567" keyboardType="phone-pad" value={recipientPhone} onChangeText={setRecipientPhone} />
      </Section>

      {!quote && (
        <View style={{ marginHorizontal: 16, marginBottom: 24 }}>
          <Button title="Review Transfer" onPress={getQuote} busy={busy} disabled={!receivingId || !AMOUNT.test(amount.trim())} />
        </View>
      )}

      {quote && (
        <>
          <View style={{ alignItems: 'center', marginBottom: 20, paddingHorizontal: 24 }}>
            <T variant="subheadline" color={colors.secondaryLabel}>{recipientName.trim() || 'The recipient'} receives</T>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
              <T variant="title3" color={colors.secondaryLabel}>{quote.payoutCurrency}</T>
              <T variant="largeTitle" tabular style={{ fontSize: 44, lineHeight: 52 }}>{formatAmount(quote.payoutAmount)}</T>
            </View>
            <T variant="subheadline" color={colors.secondaryLabel}>at {destination?.name}</T>
          </View>
          <Section header="4 · Confirm with the customer" footer="Everything is in US dollars. The recipient receives the full amount sent; the commission is paid on top.">
            <Detail label="Amount sent" value={money(quote.sendAmount, quote.sendCurrency)} />
            <Detail label="Commission" value={money(quote.commissionAmount, quote.sendCurrency)} />
            <Detail label="Customer pays" value={money(quote.totalCollectAmount, quote.sendCurrency)} strong />
          </Section>
          {!ready && <View style={{ marginHorizontal: 16, marginBottom: 16 }}><Notice tone="warning">Add the sender, the recipient’s name and their WhatsApp number to continue.</Notice></View>}
          <View style={{ marginHorizontal: 16, marginBottom: 24 }}>
            <Button title={`Create Transfer · ${money(quote.totalCollectAmount, quote.sendCurrency)}`} onPress={create} busy={busy} disabled={!ready} />
          </View>
        </>
      )}
      <ErrorNotice error={error} />
    </Screen>
  );
}
