'use client';

import { useState } from 'react';
import type { PaymentGateway } from '@/lib/contract';

/** Starts (or tries again) the gateway payment of an order, then sends the browser to the gateway */
export function PayNow({ order, phone, gateway, label = 'Pay now' }: { order: string; phone: string; gateway: PaymentGateway; label?: string }) {
  const [ask] = useState(phone === '');
  const [number, setNumber] = useState(phone);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function go() {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/pay/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ order, phone: number, gateway }),
      });
      const data = await response.json().catch(() => null);
      if (response.ok && typeof data?.redirect_url === 'string') {
        window.location.assign(data.redirect_url);
        return;
      }
      setError(typeof data?.message === 'string' ? data.message : 'We could not start the payment. Please try again.');
    } catch {
      setError('We could not start the payment. Please try again.');
    }
    setBusy(false);
  }

  return (
    <div className="mt-3 space-y-2">
      {ask && (
        <label className="block text-sm font-medium">
          Mobile number you ordered with
          <input value={number} onChange={(e) => setNumber(e.target.value)} type="tel" inputMode="tel" maxLength={20} placeholder="01XXXXXXXXX" className="field mt-1" />
        </label>
      )}
      {error && (
        <p role="alert" className="text-sm font-medium text-red-700">
          {error}
        </p>
      )}
      <button type="button" className="btn btn-primary" disabled={busy || !number} onClick={go}>
        {busy ? 'Starting the payment…' : label}
      </button>
    </div>
  );
}
