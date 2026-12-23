import { Link } from '@tanstack/react-router';
import { ArrowRight, CircleCheckBig } from 'lucide-react';
import { describeTodo, unavailableText } from '@/lib/dashboard';
import { usePermissions } from '@/lib/permissions';
import type { Dashboard } from '@/lib/schemas';

/** O que fazer agora, na ordem da API. A primeira pendência é a única com peso de botão; as outras são linhas. */
export function TodayTodo({ data, retrying, onRetry, calm }: { data: Dashboard; retrying: boolean; onRetry: () => void; calm: string }) {
  const clinical = usePermissions().can('clinical');
  const items = data.todo.flatMap((todo) => { const text = describeTodo(todo, { clinical }); return text ? [{ ...text, type: todo.type, count: todo.count }] : []; });
  const [first, ...rest] = items;
  const failed = data.unavailable;
  return (
    <section aria-labelledby="todo-title" className="today-todo">
      <h2 id="todo-title" className="today-heading">O que fazer agora</h2>
      {first && (
        <ol>
          <li key={first.type}>
            <Link {...first.link} className="today-first">
              <strong>{first.count}</strong>
              <span><b>{first.title}</b><small>{first.detail}</small></span>
              <em>{first.action} <ArrowRight aria-hidden="true" /></em>
            </Link>
          </li>
          {rest.map((item) => (
            <li key={item.type}>
              <Link {...item.link} className="today-next">
                <strong>{item.count}</strong>
                <span><b>{item.title}</b><small>{item.detail}</small></span>
                <ArrowRight aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ol>
      )}
      {!first && failed.length === 0 && (
        <div className="today-calm">
          <CircleCheckBig aria-hidden="true" />
          <div><strong>Tudo em dia</strong><p>{calm}</p></div>
        </div>
      )}
      {failed.length > 0 && (
        <p className="crm-notice today-failed" role="status">
          Não foi possível carregar {unavailableText(failed)}. {first ? 'O resto está certo.' : 'Pode haver algo a fazer que não aparece aqui.'}{' '}
          <button type="button" className="text-button" disabled={retrying} onClick={onRetry}>{retrying ? 'Carregando…' : 'Tentar de novo'}</button>
        </p>
      )}
    </section>
  );
}
