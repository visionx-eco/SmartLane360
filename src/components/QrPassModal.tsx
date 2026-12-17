import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Reservation } from '../types/smartlane';
import { AlertCircle, CheckCircle2, Clock, Navigation, ShieldCheck, X } from 'lucide-react';

interface QrPassModalProps {
  reservation: Reservation;
  onClose: () => void;
  onCancel?: (reservation: Reservation) => Promise<void>;
  onNavigate?: (reservation: Reservation) => void;
}

export const QrPassModal: React.FC<QrPassModalProps> = ({
  reservation,
  onClose,
  onCancel,
  onNavigate,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    const payload = JSON.stringify({
      app: 'SMARTLANE',
      token: reservation.qrToken,
      resId: reservation.id,
      facId: reservation.facilityId,
      plate: reservation.vehiclePlate,
    });
    QRCode.toDataURL(payload, { width: 220, margin: 1, color: { dark: '#0f172a', light: '#ffffff' } })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [reservation]);

  const handleCancel = async () => {
    if (!onCancel) return;
    setCancelling(true);
    try {
      await onCancel(reservation);
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full max-h-[90vh] overflow-y-auto shadow-xl">
        <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs text-emerald-400 font-medium">Single-Use Entry Verification Pass</p>
            <h3 className="text-lg font-semibold mt-0.5 truncate">
              {reservation.facilityName || reservation.facilityId}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close QR pass"
            className="p-2 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex flex-col items-center bg-slate-50 border border-slate-200 rounded-xl p-4">
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt={`QR Pass ${reservation.qrToken}`}
                className="w-44 h-44 rounded-lg border border-slate-200 bg-white p-2"
              />
            ) : (
              <div className="w-44 h-44 flex items-center justify-center text-xs text-slate-500">
                Generating QR...
              </div>
            )}
            <p className="mt-3 font-mono text-sm font-semibold tracking-wider text-slate-900 tabular-nums">
              {reservation.qrToken}
            </p>
            <div className="mt-1 flex items-center gap-1.5 text-xs">
              {reservation.status === 'confirmed' && (
                <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                  <ShieldCheck className="w-4 h-4" /> Active · Single-use entry pass
                </span>
              )}
              {reservation.status === 'checked_in' && (
                <span className="inline-flex items-center gap-1 text-slate-700 font-medium">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" /> Used at {new Date(reservation.qrUsedAt || reservation.updatedAt).toLocaleTimeString()}
                </span>
              )}
              {(reservation.status === 'cancelled' || reservation.status === 'expired') && (
                <span className="inline-flex items-center gap-1 text-rose-700 font-medium">
                  <AlertCircle className="w-4 h-4" /> {reservation.status.toUpperCase()} — Invalid for entry
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs border-t border-slate-200 pt-3">
            <div>
              <span className="text-slate-500 block">Vehicle</span>
              <span className="font-medium text-slate-900 font-mono">{reservation.vehiclePlate}</span>
            </div>
            <div>
              <span className="text-slate-500 block">Estimated Tariff</span>
              <span className="font-medium text-slate-900 tabular-nums">INR {reservation.estimatedFeeInr ?? 0}</span>
            </div>
            <div>
              <span className="text-slate-500 block">Arrival Window From</span>
              <span className="font-medium text-slate-900 tabular-nums">
                {new Date(reservation.validFrom).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">Window Expires</span>
              <span className="font-medium text-slate-900 tabular-nums">
                {new Date(reservation.validUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>
          </div>

          <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-900">
            <Clock className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
            <p>
              This QR pass verifies your bay reservation at the entrance gate. It is single-use and is not a payment receipt.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
            {reservation.status === 'confirmed' && onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate(reservation)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg transition-colors"
              >
                <Navigation className="w-3.5 h-3.5" />
                Navigate to Parking
              </button>
            )}
            {reservation.status === 'confirmed' && onCancel && (
              <button
                type="button"
                disabled={cancelling}
                onClick={handleCancel}
                className="px-4 py-2 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100 disabled:opacity-50 transition-colors"
              >
                {cancelling ? 'Cancelling...' : 'Cancel Reservation'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 transition-colors"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
