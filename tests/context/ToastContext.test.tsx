import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, useToastActions, useToastList } from '../../src/context/ToastContext';

function ToastHarness() {
  const toasts = useToastList();
  const { pushToast, dismissToast } = useToastActions();
  return (
    <div>
      <button onClick={() => pushToast({ type: 'success', title: 'Saved flag', description: 'Done' })}>
        Push Toast
      </button>
      <div data-testid="count">{toasts.length}</div>
      {toasts.map((t) => (
        <div key={t.id}>
          <span>{t.title}</span>
          <button onClick={() => dismissToast(t.id)}>Dismiss {t.title}</button>
        </div>
      ))}
    </div>
  );
}

describe('ToastContext', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('pushes toasts, caps queue to 4 items, supports manual dismiss and 4.5s auto-dismiss', () => {
    render(
      <ToastProvider>
        <ToastHarness />
      </ToastProvider>
    );

    const pushBtn = screen.getByText('Push Toast');
    for (let i = 0; i < 5; i++) {
      fireEvent.click(pushBtn);
    }
    expect(screen.getByTestId('count').textContent).toBe('4');

    const dismissBtns = screen.getAllByText('Dismiss Saved flag');
    fireEvent.click(dismissBtns[0]);
    expect(screen.getByTestId('count').textContent).toBe('3');

    act(() => {
      vi.advanceTimersByTime(4600);
    });
    expect(screen.getByTestId('count').textContent).toBe('0');
  });

  it('throws when hooks are used outside ToastProvider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    function BadList() {
      useToastList();
      return null;
    }
    function BadActions() {
      useToastActions();
      return null;
    }
    expect(() => render(<BadList />)).toThrow(/ToastProvider/);
    expect(() => render(<BadActions />)).toThrow(/ToastProvider/);
    spy.mockRestore();
  });
});
