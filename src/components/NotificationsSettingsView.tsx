import React, { useEffect, useState } from 'react';
import { Bell, Check, Settings } from 'lucide-react';
import { AppNotification, UserProfile } from '../types/smartlane';

interface NotificationsSettingsViewProps {
  userProfile: UserProfile | null;
  notifications: AppNotification[];
  freshnessLimitMin: number;
  defaultLimitedThresholdPct: number;
  onChangeFreshnessLimit: (mins: number) => void;
  onChangeDefaultLimitedThresholdPct: (pct: number) => void;
  onMarkNotificationRead: (id: string) => Promise<void>;
  onUpdateProfile: (updates: { name?: string; phone?: string; preferredLanguage?: string }) => Promise<void>;
}

export const NotificationsSettingsView: React.FC<NotificationsSettingsViewProps> = ({
  userProfile,
  notifications,
  freshnessLimitMin,
  defaultLimitedThresholdPct,
  onChangeFreshnessLimit,
  onChangeDefaultLimitedThresholdPct,
  onMarkNotificationRead,
  onUpdateProfile,
}) => {
  const [name, setName] = useState(userProfile?.name || '');
  const [phone, setPhone] = useState(userProfile?.phone || '');
  const [lang, setLang] = useState(userProfile?.preferredLanguage || 'en');
  const [savedMsg, setSavedMsg] = useState('');

  useEffect(() => {
    setName(userProfile?.name || '');
    setPhone(userProfile?.phone || '');
    setLang(userProfile?.preferredLanguage || 'en');
  }, [userProfile?.uid, userProfile?.name, userProfile?.phone, userProfile?.preferredLanguage]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userProfile) return;
    await onUpdateProfile({ name: name.trim(), phone: phone.trim(), preferredLanguage: lang });
    setSavedMsg('Profile preferences updated.');
    setTimeout(() => setSavedMsg(''), 3000);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Notifications Feed */}
      <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-emerald-600" />
            <h2 className="text-base font-bold text-slate-900">In-App Notifications</h2>
          </div>
          <span className="text-xs text-slate-500">SMS & Push: Unavailable (no external gateway)</span>
        </div>

        {notifications.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 bg-slate-50 rounded-lg border border-slate-100">
            No notifications yet. Confirmations, cancellations, and authority decisions appear here.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {notifications.map((n) => (
              <div key={n.id} className="py-3 flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className={`text-xs font-semibold ${n.read ? 'text-slate-700' : 'text-slate-900'}`}>
                      {n.title}
                    </span>
                    {!n.read && <span className="text-[10px] font-semibold text-emerald-700 uppercase">New</span>}
                  </div>
                  <p className="text-xs text-slate-600">{n.message}</p>
                  <div className="text-[11px] text-slate-400 tabular-nums">
                    {new Date(n.createdAt).toLocaleString()}
                  </div>
                </div>
                {!n.read && (
                  <button
                    type="button"
                    onClick={() => onMarkNotificationRead(n.id)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-slate-200 rounded-md hover:bg-slate-50 shrink-0"
                  >
                    <Check className="w-3 h-3" /> Read
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Settings & Profile */}
      <div className="lg:col-span-5 space-y-5">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-slate-700" />
            <h2 className="text-base font-bold text-slate-900">Availability Engine Settings</h2>
          </div>
          <div className="space-y-2 text-xs">
            <label className="block font-medium text-slate-700">
              Freshness Limit: <strong className="tabular-nums">{freshnessLimitMin} minutes</strong>
            </label>
            <input
              type="range"
              min={1}
              max={60}
              value={freshnessLimitMin}
              onChange={(e) => onChangeFreshnessLimit(Number(e.target.value))}
              className="w-full accent-emerald-600"
            />
            <p className="text-slate-500">
              Facilities whose latest source reading is older than {freshnessLimitMin} minutes automatically display as{' '}
              <strong>UNKNOWN</strong> (never shown as FREE). Default policy: 15 minutes.
            </p>
          </div>
          <div className="space-y-2 text-xs border-t border-slate-100 pt-3">
            <label className="block font-medium text-slate-700">
              Default LIMITED Threshold: <strong className="tabular-nums">{defaultLimitedThresholdPct}%</strong>
            </label>
            <input
              type="range"
              min={1}
              max={50}
              value={defaultLimitedThresholdPct}
              onChange={(e) => onChangeDefaultLimitedThresholdPct(Number(e.target.value))}
              className="w-full accent-emerald-600"
            />
            <p className="text-slate-500">
              Facilities with verified capacity &le; {defaultLimitedThresholdPct}% remaining display as{' '}
              <strong>LIMITED</strong> (default 10%), unless overridden per facility by an Operator or Authority.
            </p>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h2 className="text-base font-bold text-slate-900">Driver / Account Profile</h2>
          {userProfile ? (
            <form onSubmit={handleSave} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Full Name</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Email (Verified)</label>
                <input
                  type="text"
                  disabled
                  value={userProfile.email}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-slate-50 text-slate-500"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Phone</label>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+91-..."
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Preferred Language</label>
                <select
                  value={lang}
                  onChange={(e) => setLang(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm bg-white"
                >
                  <option value="en">English</option>
                  <option value="hi">Hindi (हिन्दी)</option>
                  <option value="mr">Marathi (मराठी)</option>
                </select>
              </div>
              <div>
                <span className="text-slate-500">Assigned Role: </span>
                <strong className="uppercase text-slate-900">{userProfile.role}</strong>
              </div>
              {savedMsg && <p className="text-emerald-700 font-medium">{savedMsg}</p>}
              <button
                type="submit"
                className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white font-semibold rounded-lg"
              >
                Save Profile
              </button>
            </form>
          ) : (
            <p className="text-xs text-slate-500">Sign in to edit your profile and notification preferences.</p>
          )}
        </div>
      </div>
    </div>
  );
};
