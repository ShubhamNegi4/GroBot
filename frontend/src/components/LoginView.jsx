import React, { useState } from 'react';
import { ArrowRight, CheckCircle2, Eye, EyeOff, ShieldCheck, Store, Wrench } from 'lucide-react';
import { useGrobot } from '../context/GrobotContext';
import { SHOP_DIRECTORY } from '../data/mockGrobotData';
import logo from '../assets/grobot-logo.png';

const ROLES = [
  { id: 'shopkeeper', name: 'Shopkeeper', detail: 'Store owner', icon: Store },
  { id: 'admin', name: 'Administrator', detail: 'All 8 stores', icon: ShieldCheck },
  { id: 'technician', name: 'Technician', detail: 'Faults & repairs', icon: Wrench },
];

function Credentials({ busy, destination }) {
  const [visible, setVisible] = useState(false);
  const ToggleIcon = visible ? EyeOff : Eye;
  return (
    <div className="login-credentials">
      <label>
        Login ID
        <input name="identifier" autoComplete="username" autoCapitalize="none" spellCheck={false} required />
      </label>
      <div>
        <label htmlFor="password">Password</label>
        <div className="password-field">
          <input id="password" name="password" type={visible ? 'text' : 'password'}
            autoComplete="current-password" required />
          <button type="button" aria-label={visible ? 'Hide password' : 'Show password'}
            onClick={() => setVisible(value => !value)}>
            <ToggleIcon size={21} aria-hidden="true" />
          </button>
        </div>
      </div>
      <button type="submit" className="login-submit" disabled={busy}>
        {busy ? 'Signing in…' : 'Sign in to ' + destination}
        {!busy && <ArrowRight size={21} aria-hidden="true" />}
      </button>
    </div>
  );
}

export default function LoginView() {
  const { signInWithMongo } = useGrobot();
  const [role, setRole] = useState('shopkeeper');
  const [shopId, setShopId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const owner = role === 'shopkeeper';
  const destination = owner ? 'Shop ' + Number(shopId.slice(-3)) : ROLES.find(r => r.id === role).name;

  async function submit(e) {
    e.preventDefault();
    if (busy || (owner && !shopId)) return;
    const data = new FormData(e.currentTarget);
    const identifier = data.get('identifier')?.trim();
    if (!identifier) return setError('Enter your login ID.');
    setBusy(true);
    setError('');
    try {
      await signInWithMongo({
        identifier, password: data.get('password'), role,
        ...(owner && { shop_id: shopId }),
      });
    } catch (err) {
      setError(err.status === 401 ? (owner ? 'Check the selected store, login ID and password.' :
        'Check your role, login ID and password.') :
        err.status === 429 ? 'Too many attempts. Please try again later.' :
        err.status === 403 ? 'Contact your administrator to activate your account.' :
        'Sign-in is unavailable. Try again or contact your administrator.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shop-login">
      <div className="login-layout">
        <section className="login-intro">
          <div className="login-logo"><img src={logo} alt="GroBot" /></div>
          <div className="login-summary">
            <h2>Automated Store Pest<br />Detection &amp; Monitoring</h2>
            <p>See what the camera spotted, where it happened and which areas still need attention.</p>
          </div>
          <ul>
            <li><Eye />Review photos from your store</li>
            <li><CheckCircle2 />Review sightings and report false detections</li>
            <li><Wrench />Report equipment issues to a technician</li>
          </ul>
        </section>
        <form className="login-panel" onSubmit={submit} aria-busy={busy}>
          <h1>Choose Your Role</h1>
          <p>Select your role to sign in.</p>
          <fieldset disabled={busy}>
            <div className="login-roles" role="group" aria-label="Role">
              {ROLES.map(({ id, name, detail, icon: Icon }) => (
                <button key={id} type="button" aria-pressed={role === id}
                  onClick={() => {
                    if (role === id) return;
                    setRole(id);
                    setShopId('');
                    setError('');
                  }}>
                  <Icon size={27} aria-hidden="true" />
                  <strong>{name}</strong>
                  <span>{detail}</span>
                </button>
              ))}
            </div>
            {owner && (
              <label>
                Select store
                <select value={shopId} required onChange={e => {
                  setShopId(e.target.value);
                  setError('');
                }}>
                  <option value="">Choose your store</option>
                  {SHOP_DIRECTORY.map(shop => (
                    <option key={shop.shop_id} value={shop.shop_id}>
                      Shop {Number(shop.shop_id.slice(-3))} · {shop.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(!owner || shopId) && (
              <Credentials key={role + shopId} busy={busy} destination={destination} />
            )}
          </fieldset>
          {error && <p role="alert">{error}</p>}
        </form>
      </div>
    </main>
  );
}
