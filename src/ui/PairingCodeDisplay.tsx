import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  QrCode,
  RefreshCw,
} from 'lucide-react';

export interface PairingCodeDisplayProps {
  code: string;
  qr: string;
  expiresAt: number;
  role?: 'caregiver' | 'hub';
  loading?: boolean;
  onRegenerate?: () => void;
  onExpired?: () => void;
  className?: string;
}

function formatCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function PairingCodeDisplay({
  code,
  qr,
  expiresAt,
  role = 'caregiver',
  loading = false,
  onRegenerate,
  onExpired,
  className = '',
}: PairingCodeDisplayProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState(false);
  const [copied, setCopied] = useState(false);
  const [remainingMs, setRemainingMs] = useState(() => Math.max(0, expiresAt - Date.now()));
  const expiredNotifiedRef = useRef(false);

  // Generate QR data URL whenever qr string changes
  useEffect(() => {
    let active = true;
    setQrError(false);

    if (!qr) {
      setQrDataUrl(null);
      return;
    }

    QRCode.toDataURL(qr, {
      width: 192,
      margin: 1,
      color: {
        dark: '#171C26',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) {
          setQrDataUrl(null);
          setQrError(true);
        }
      });

    return () => {
      active = false;
    };
  }, [qr]);

  // Monotonic countdown tied to expiresAt
  useEffect(() => {
    expiredNotifiedRef.current = false;
    const nowMono = () =>
      typeof performance !== 'undefined' ? performance.now() : Date.now();
    const initialRemaining = Math.max(0, expiresAt - Date.now());
    const startMono = nowMono();
    setRemainingMs(initialRemaining);

    if (initialRemaining <= 0) {
      expiredNotifiedRef.current = true;
      onExpired?.();
      return;
    }

    const timer = window.setInterval(() => {
      const elapsed = nowMono() - startMono;
      const next = Math.max(0, initialRemaining - elapsed);
      setRemainingMs(next);
      if (next <= 0 && !expiredNotifiedRef.current) {
        expiredNotifiedRef.current = true;
        onExpired?.();
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [expiresAt, onExpired]);

  const handleCopy = async () => {
    if (!code) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const digits = code.replace(/\s+/g, '').padEnd(6, '·').slice(0, 6).split('');
  const isExpired = remainingMs <= 0;

  return (
    <div
      className={`rounded-2xl border border-[#E5E1D8] bg-white p-5 text-[#171C26] shadow-xs ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold tracking-tight text-[#171C26]">
            {role === 'hub' ? 'Home Hub pairing code' : 'Caregiver pairing code'}
          </h3>
          <p className="mt-0.5 text-xs text-[#525D70]">
            Single-use code. Scan the QR code or enter these 6 digits.
          </p>
        </div>

        {/* Live 15-minute countdown */}
        {isExpired ? (
          <span
            role="status"
            className="inline-flex items-center gap-1.5 rounded-full border border-rose-300 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-900"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Code expired</span>
          </span>
        ) : (
          <span
            role="timer"
            aria-label={`Expires in ${formatCountdown(remainingMs)}`}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#99D5C9] bg-[#E6F4F1] px-2.5 py-1 font-mono text-xs font-semibold text-[#0D5F59]"
          >
            <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Expires in {formatCountdown(remainingMs)}</span>
          </span>
        )}
      </div>

      <div className="mt-5 flex flex-col items-center gap-5 sm:flex-row sm:items-start">
        {/* QR Code */}
        <div className="flex h-44 w-44 shrink-0 items-center justify-center rounded-2xl border border-[#E5E1D8] bg-white p-2.5 shadow-xs">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`QR code for pairing code ${code}`}
              className={`h-full w-full object-contain ${isExpired ? 'opacity-35 grayscale' : ''}`}
            />
          ) : (
            <div className="flex flex-col items-center gap-1.5 text-center text-xs text-[#525D70]">
              <QrCode className="h-8 w-8 text-[#0F766E]/60" aria-hidden="true" />
              <span>{qrError ? 'Use 6-digit code' : 'Generating QR…'}</span>
            </div>
          )}
        </div>

        {/* 6-digit monospace boxes + Actions */}
        <div className="flex flex-1 flex-col items-center sm:items-start">
          <div
            aria-label={`Pairing code ${digits.join(' ')}`}
            className={`flex items-center gap-1.5 sm:gap-2 ${isExpired ? 'opacity-50' : ''}`}
          >
            {digits.map((digit, idx) => (
              <span
                key={idx}
                className="flex h-12 w-10 items-center justify-center rounded-xl border border-[#E5E1D8] bg-[#F8F7F4] font-mono text-2xl font-semibold text-[#171C26] sm:h-14 sm:w-11"
              >
                {digit}
              </span>
            ))}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={loading || isExpired || !code}
              onClick={() => void handleCopy()}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-4 text-sm font-semibold text-[#171C26] transition-colors hover:bg-[#F8F7F4] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {copied ? (
                <>
                  <Check className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4 shrink-0 text-[#0F766E]" aria-hidden="true" />
                  <span>Copy code</span>
                </>
              )}
            </button>

            {onRegenerate && (
              <button
                type="button"
                disabled={loading}
                onClick={onRegenerate}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#0F766E] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#0D5F59] disabled:opacity-60"
              >
                <RefreshCw
                  className={`h-4 w-4 shrink-0 ${loading ? 'motion-safe:animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>New code</span>
              </button>
            )}
          </div>

          <span className="sr-only" aria-live="polite">
            {copied ? 'Pairing code copied to clipboard.' : ''}
          </span>
        </div>
      </div>
    </div>
  );
}
