import { useAuth } from '../auth/AuthContext';

export function Home() {
  const { me } = useAuth();
  return (
    <div>
      <h2>Good to see you, {me?.staff.name.split(' ')[0]}</h2>
      <p className="muted">The new Suru ERP is being rebuilt module by module. Screens marked “soon” in the menu are on their way.</p>
    </div>
  );
}
