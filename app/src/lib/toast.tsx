import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';

// The original ERP's toast: bottom-right, dark for ok, red for warnings, gone after 3 seconds.
type Kind = 'ok' | 'warn';
const Ctx = createContext<(msg: string, kind?: Kind) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [t, setT] = useState<{ msg: string; kind: Kind } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = useCallback((msg: string, kind: Kind = 'ok') => {
    setT({ msg, kind });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setT(null), 3000);
  }, []);
  return (
    <Ctx.Provider value={show}>
      {children}
      <div className={'toast' + (t ? ` show ${t.kind}` : '')} role="status">{t && <span>{t.msg}</span>}</div>
    </Ctx.Provider>
  );
}
export const useToast = () => useContext(Ctx);
