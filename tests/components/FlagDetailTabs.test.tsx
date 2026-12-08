import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FlagSettingsTab } from '../../src/components/FlagSettingsTab';
import { FlagTargetingTab } from '../../src/components/FlagTargetingTab';
import { FlagVariationsTab } from '../../src/components/FlagVariationsTab';
import { ReviewSaveModal } from '../../src/components/ReviewSaveModal';
import { useWorkspace } from '../../src/context/WorkspaceContext';
import { sandboxEngine } from '../../src/services/sandboxEngine';
import type { FeatureFlag } from '../../src/types/featureFlags';
import { renderWithWorkspace } from '../testUtils';

function WhenProjectReady({ children }: { children: React.ReactNode }) {
  const { activeProject } = useWorkspace();
  if (!activeProject) return null;
  return <>{children}</>;
}

afterEach(() => {
  vi.restoreAllMocks();
});

function getSandboxFlags(): FeatureFlag[] {
  return sandboxEngine.getFlags('default');
}

describe('FlagTargetingTab', () => {
  it('supports visual rule editing, prerequisites, individual targets, rollout editor, JSON mode, simulator, and review-save', async () => {
    const onFlagUpdated = vi.fn();
    const onDirtyChange = vi.fn();

    function Harness() {
      const [flags, setFlags] = React.useState<FeatureFlag[]>(() => getSandboxFlags());
      const flag = flags[0];
      return (
        <>
          <FlagTargetingTab
            flag={flag}
            allFlags={flags}
            onFlagUpdated={(updated) => {
              onFlagUpdated(updated);
              setFlags((prev) => prev.map((f) => (f.key === updated.key ? updated : f)));
            }}
            onDirtyChange={onDirtyChange}
          />
          <ReviewSaveModal />
        </>
      );
    }

    renderWithWorkspace(<Harness />);
    expect(await screen.findByText(/Targeting configuration for/i)).toBeInTheDocument();
    await screen.findAllByText('Production');

    // Open "+" environment picker and pin/search
    fireEvent.click(screen.getByTitle('Pin or switch environments'));
    const envSearch = screen.getByPlaceholderText(/Find environment/i);
    fireEvent.change(envSearch, { target: { value: 'stag' } });
    fireEvent.click(screen.getByRole('button', { name: /Staging/i }));

    // Toggle flag switch off/on
    const masterSwitch = screen.getByLabelText('Toggle flag targeting');
    fireEvent.click(masterSwitch);
    expect(screen.getByRole('button', { name: /Review and save/i })).toBeInTheDocument();

    // Open insert menu -> Target individuals & Prerequisite & Custom rule
    const insertBtn = screen.getByTitle('Add prerequisite, individual targets, or targeting rule');
    fireEvent.click(insertBtn);
    fireEvent.click(screen.getByRole('button', { name: /Target individuals/i }));
    const targetInputs = screen.getAllByPlaceholderText(/Add context keys/i);
    fireEvent.change(targetInputs[0], { target: { value: 'usr_alpha, usr_beta' } });
    fireEvent.keyDown(targetInputs[0], { key: 'Enter' });
    expect(screen.getByText('usr_alpha')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Remove usr_alpha'));
    expect(screen.queryByText('usr_alpha')).not.toBeInTheDocument();

    fireEvent.click(insertBtn);
    fireEvent.click(screen.getByRole('button', { name: /Add prerequisite flag/i }));
    expect(screen.getByText(/Prerequisites/i)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Remove prerequisite'));

    fireEvent.click(insertBtn);
    fireEvent.click(screen.getByRole('button', { name: /Build a custom rule/i }));
    fireEvent.click(insertBtn);
    fireEvent.click(screen.getByRole('button', { name: /Build a custom rule/i }));
    fireEvent.click(screen.getAllByRole('button', { name: /Add condition/i })[0]);
    const negateBtns = screen.getAllByRole('button', { name: /^IS$/ });
    fireEvent.click(negateBtns[0]);
    expect(screen.getAllByRole('button', { name: /^NOT$/ }).length).toBeGreaterThan(0);

    // Move rule up/down and delete extra rule
    const moveDownBtns = screen.queryAllByTitle(/Move rule down/i);
    if (moveDownBtns[0]) fireEvent.click(moveDownBtns[0]);
    const moveUpBtns = screen.queryAllByTitle(/Move rule up/i);
    if (moveUpBtns[1]) fireEvent.click(moveUpBtns[1]);
    const deleteRuleBtns = screen.queryAllByTitle(/Delete rule/i);
    if (deleteRuleBtns.length > 0) fireEvent.click(deleteRuleBtns[deleteRuleBtns.length - 1]);

    // Edit Default rule -> switch to percentage rollout and adjust weights & bucketBy
    fireEvent.click(screen.getByRole('button', { name: /^Edit$/i }));
    const serveSelects = screen.getAllByRole('combobox');
    const defaultServeSelect = serveSelects[serveSelects.length - 1];
    fireEvent.change(defaultServeSelect, { target: { value: '__rollout__' } });
    expect(screen.getByText(/Total: 100%/i)).toBeInTheDocument();
    const spinButtons = screen.getAllByRole('spinbutton');
    if (spinButtons.length >= 2) {
      fireEvent.change(spinButtons[0], { target: { value: '60' } });
      fireEvent.change(spinButtons[1], { target: { value: '40' } });
    }
    const bucketByInput = screen.queryByDisplayValue('key');
    if (bucketByInput) fireEvent.change(bucketByInput, { target: { value: 'email' } });

    // Collapse/expand all cards
    fireEvent.click(screen.getByTitle(/Collapse all rule cards/i));
    fireEvent.click(screen.getByTitle(/Expand all rule cards/i));

    // Evaluation simulator (both existing context & custom invalid/valid JSON)
    fireEvent.click(screen.getByTitle('Test evaluation against a context'));
    expect(screen.getByText(/Test evaluation against current draft/i)).toBeInTheDocument();
    const simSelect = screen.getByDisplayValue(/:/i);
    fireEvent.change(simSelect, { target: { value: '__custom__' } });
    const simTextarea = screen.getByDisplayValue(/usr_test_preview/i);
    fireEvent.change(simTextarea, { target: { value: '{broken' } });
    expect(screen.getByText(/Invalid JSON in custom context editor/i)).toBeInTheDocument();
    fireEvent.change(simTextarea, { target: { value: '{"key":"u1","kind":"user"}' } });
    expect(screen.getByText(/Serves:/i)).toBeInTheDocument();

    // JSON editor mode: test validation errors and valid edit
    fireEvent.click(screen.getByRole('button', { name: /^JSON$/i }));
    const textboxes = screen.getAllByRole('textbox');
    const jsonArea = textboxes[textboxes.length - 1];
    fireEvent.change(jsonArea, { target: { value: '[]' } });
    expect(screen.getAllByText(/Targeting JSON must be a JSON object/i).length).toBeGreaterThan(0);
    fireEvent.change(jsonArea, { target: { value: '{"fallthrough": "bad"}' } });
    expect(screen.getAllByText(/"fallthrough" must be an object/i).length).toBeGreaterThan(0);
    fireEvent.change(jsonArea, { target: { value: '{"prerequisites": "bad"}' } });
    expect(screen.getAllByText(/"prerequisites" must be an array/i).length).toBeGreaterThan(0);
    fireEvent.change(jsonArea, { target: { value: '{"targets": "bad"}' } });
    expect(screen.getAllByText(/"targets" must be an array/i).length).toBeGreaterThan(0);
    fireEvent.change(jsonArea, { target: { value: '{"rules": "bad"}' } });
    expect(screen.getAllByText(/"rules" must be an array/i).length).toBeGreaterThan(0);

    // Valid JSON edit with rollout, prerequisites, targets, and rules -> exercises all JSON validators
    fireEvent.change(jsonArea, {
      target: {
        value: JSON.stringify({
          on: false,
          offVariation: 1,
          fallthrough: {
            rollout: {
              variations: [
                { variation: 0, weight: 50000 },
                { variation: 1, weight: 50000 },
              ],
            },
          },
          prerequisites: [{ key: 'new-checkout-flow', variation: 0 }],
          targets: [{ variation: 0, values: ['usr_vip_1'] }],
          rules: [
            {
              id: 'r1',
              description: 'VIP rule',
              clauses: [{ attribute: 'plan', op: 'in', values: ['enterprise'], negate: false }],
              variation: 0,
            },
          ],
        }),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: /Format JSON/i }));
    fireEvent.click(screen.getByTitle('Copy targeting JSON'));
    fireEvent.click(screen.getByRole('button', { name: /^Visual$/i }));
    fireEvent.mouseDown(document.body);

    // Review and save via ReviewSaveModal
    fireEvent.click(screen.getByRole('button', { name: /Review and save/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Save changes$/i }));
    });
    await waitFor(() => {
      expect(onFlagUpdated).toHaveBeenCalled();
    });
  });
});

describe('FlagVariationsTab', () => {
  it('adds, edits, validates, removes, and saves multivariate string and JSON variations', async () => {
    const onFlagUpdated = vi.fn();
    const stringFlag: FeatureFlag = {
      ...getSandboxFlags()[0],
      key: 'checkout-theme',
      name: 'Checkout Theme',
      kind: 'multivariate',
      variations: [
        { _id: 'v1', value: 'classic', name: 'Classic', description: 'Original' },
        { _id: 'v2', value: 'modern', name: 'Modern', description: 'Refreshed' },
      ],
    };

    renderWithWorkspace(
      <>
        <FlagVariationsTab flag={stringFlag} onFlagUpdated={onFlagUpdated} />
        <ReviewSaveModal />
      </>
    );

    await screen.findByText(/Core Commerce Platform/i);
    expect(screen.getByText('Variation 1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Add variation/i }));
    expect(screen.getByText('Variation 3')).toBeInTheDocument();

    // Edit variation name
    const nameInputs = screen.getAllByPlaceholderText('Optional display name');
    fireEvent.change(nameInputs[0], { target: { value: 'Classic v2' } });

    // Remove the newly added variation
    const removeBtns = screen.getAllByLabelText('Remove variation');
    fireEvent.click(removeBtns[removeBtns.length - 1]);
    expect(screen.queryByText('Variation 3')).not.toBeInTheDocument();

    // Save variations opens ReviewSaveModal
    fireEvent.click(screen.getByRole('button', { name: /Save variations/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));
  });

  it('validates invalid number and JSON values', async () => {
    const jsonFlag: FeatureFlag = {
      ...getSandboxFlags()[0],
      key: 'json-cfg',
      kind: 'multivariate',
      variations: [
        { _id: 'j1', value: { a: 1 }, name: 'A' },
        { _id: 'j2', value: { a: 2 }, name: 'B' },
      ],
    };

    const { rerender } = renderWithWorkspace(
      <FlagVariationsTab flag={jsonFlag} onFlagUpdated={vi.fn()} />
    );
    await screen.findByText(/Core Commerce Platform/i);
    const textareas = screen.getAllByRole('textbox').filter((el) => el.tagName === 'TEXTAREA');
    fireEvent.change(textareas[0], { target: { value: '{invalid' } });
    fireEvent.click(screen.getByRole('button', { name: /Save variations/i }));
    expect(screen.getByText(/contains invalid JSON/i)).toBeInTheDocument();

    const numFlag: FeatureFlag = {
      ...getSandboxFlags()[0],
      key: 'num-cfg',
      kind: 'multivariate',
      variations: [
        { _id: 'n1', value: 10, name: 'Ten' },
        { _id: 'n2', value: 20, name: 'Twenty' },
      ],
    };
    rerender(<FlagVariationsTab flag={numFlag} onFlagUpdated={vi.fn()} />);
    const numInput = screen.getByDisplayValue('10');
    fireEvent.change(numInput, { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: /Save variations/i }));
    expect(screen.getByText(/must be a valid number/i)).toBeInTheDocument();
  });
});

describe('FlagSettingsTab', () => {
  it('saves general settings, switches SDK snippets, archives, and permanently deletes a flag', async () => {
    const onFlagUpdated = vi.fn();
    const onFlagDeleted = vi.fn();
    const flag = getSandboxFlags()[0];

    renderWithWorkspace(
      <WhenProjectReady>
        <FlagSettingsTab flag={flag} onFlagUpdated={onFlagUpdated} onFlagDeleted={onFlagDeleted} />
        <ReviewSaveModal />
      </WhenProjectReady>
    );

    // Wait for WorkspaceProvider to finish loading activeProject
    await screen.findByLabelText(/^Name$/i);

    // Clicking save with no changes shows info toast (no modal)
    fireEvent.click(screen.getByRole('button', { name: /Save settings/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Update name, description, tags, checkboxes and save
    fireEvent.change(screen.getByLabelText(/^Name$/i), { target: { value: `${flag.name} Updated` } });
    fireEvent.change(screen.getByLabelText(/^Description$/i), { target: { value: 'Updated desc' } });
    fireEvent.change(screen.getByLabelText(/Tags/i), { target: { value: 'alpha, beta' } });
    fireEvent.click(screen.getByLabelText(/Temporary flag/i));
    fireEvent.click(screen.getByLabelText(/Client-side ID/i));
    fireEvent.click(screen.getByLabelText(/Mobile key/i));

    fireEvent.click(screen.getByRole('button', { name: /Save settings/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await act(async () => {
      const saveButtons = screen.getAllByRole('button', { name: /^Save settings$/i });
      fireEvent.click(saveButtons[saveButtons.length - 1]);
    });
    await waitFor(() => {
      expect(onFlagUpdated).toHaveBeenCalled();
    });

    // Switch SDK code snippet tabs and copy
    fireEvent.click(screen.getByRole('button', { name: 'Node.js SDK' }));
    expect(screen.getByText(/getObjectValue/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'REST API' }));
    expect(screen.getByText(/curl -X PATCH/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Copy$/i }));

    // Archive toggle opens review modal
    fireEvent.click(screen.getByRole('button', { name: /Archive flag/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

    // Permanent delete requires exact key confirmation
    const delBtn = screen.getByRole('button', { name: /Delete flag/i });
    expect(delBtn).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText(flag.key), { target: { value: flag.key } });
    expect(delBtn).not.toBeDisabled();
    await act(async () => {
      fireEvent.click(delBtn);
    });
    await waitFor(() => {
      expect(onFlagDeleted).toHaveBeenCalledTimes(1);
    });
  });
});
