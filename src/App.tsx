import { useState } from 'react';
import ScanPage from './pages/ScanPage';
import LogPage from './pages/LogPage';
import InsightsPage from './pages/InsightsPage';
import HistoryPage from './pages/HistoryPage';
import SettingsPage from './pages/SettingsPage';
import { useModel } from './hooks';

const TABS = [
  { key: 'scan', label: 'Scan', icon: '📷' },
  { key: 'log', label: 'Log', icon: '📝' },
  { key: 'insights', label: 'Insights', icon: '🔎' },
  { key: 'history', label: 'History', icon: '🕘' },
  { key: 'settings', label: 'Data', icon: '⚙️' },
] as const;
type TabKey = typeof TABS[number]['key'];

export default function App() {
  const [tab, setTab] = useState<TabKey>('scan');
  const model = useModel();

  return (
    <>
      <main className="app-main">
        {tab === 'scan' && <ScanPage model={model} />}
        {tab === 'log' && <LogPage />}
        {tab === 'insights' && <InsightsPage model={model} />}
        {tab === 'history' && <HistoryPage />}
        {tab === 'settings' && <SettingsPage />}
      </main>
      <nav className="tabbar">
        {TABS.map(t => (
          <button key={t.key} className={tab === t.key ? 'active' : ''} onClick={() => setTab(t.key)}>
            <span className="ticon">{t.icon}</span>{t.label}
          </button>
        ))}
      </nav>
    </>
  );
}
