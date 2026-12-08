import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextsView } from '../../src/components/ContextsView';
import { ProjectsEnvsView } from '../../src/components/ProjectsEnvsView';
import { ReviewSaveModal } from '../../src/components/ReviewSaveModal';
import { SegmentsView } from '../../src/components/SegmentsView';
import { renderWithWorkspace } from '../testUtils';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SegmentsView', () => {
  it('lists, searches, creates, edits targets/rules, saves, and deletes segments', async () => {
    function SegmentsHarness() {
      const [createOpen, setCreateOpen] = React.useState(false);
      return (
        <>
          <button type="button" onClick={() => setCreateOpen(true)}>
            Trigger Create
          </button>
          <SegmentsView
            createOpen={createOpen}
            onCloseCreate={() => setCreateOpen(false)}
            onOpenCreate={() => setCreateOpen(true)}
          />
          <ReviewSaveModal />
        </>
      );
    }

    renderWithWorkspace(<SegmentsHarness />);
    expect(await screen.findByRole('heading', { name: /^Segments$/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Configure' }).length).toBeGreaterThan(0);
    });

    // Search and clear
    const searchInput = screen.getByLabelText('Search segments');
    fireEvent.change(searchInput, { target: { value: 'nonexistent-seg' } });
    expect(screen.getByText(/No segments found/i)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Clear segment search'));

    // Click Configure on an existing segment first, copy its key, and refresh list
    const configBtns = screen.getAllByRole('button', { name: 'Configure' });
    fireEvent.click(configBtns[0]);
    const copyButtons = screen.queryAllByTitle(/Copy/i);
    if (copyButtons[0]) fireEvent.click(copyButtons[0]);
    const refreshSegBtn = screen.queryByRole('button', { name: /Refresh/i });
    if (refreshSegBtn) fireEvent.click(refreshSegBtn);

    // Create a new segment via drawer
    fireEvent.click(screen.getByText('Trigger Create'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(/VIP Customers/i), { target: { value: 'QA Testers' } });
    fireEvent.change(screen.getByPlaceholderText(/beta, revenue/i), { target: { value: 'qa, internal' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Create segment$/i }));
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Editor opens automatically for the created segment: edit name/desc, add/remove included/excluded targets and rules
    const segNameInput = screen.queryByDisplayValue('QA Testers');
    if (segNameInput) fireEvent.change(segNameInput, { target: { value: 'QA Testers Team' } });

    const includeInput = await screen.findByPlaceholderText(/Add context keys/i);
    fireEvent.change(includeInput, { target: { value: 'usr_qa_1, usr_qa_2' } });
    fireEvent.click(screen.getByRole('button', { name: /^Include$/i }));
    expect(screen.getByText('usr_qa_1')).toBeInTheDocument();
    fireEvent.change(includeInput, { target: { value: 'usr_qa_3' } });
    fireEvent.keyDown(includeInput, { key: 'Enter' });

    const excludeInput = screen.getByPlaceholderText(/Exclude context keys/i);
    fireEvent.change(excludeInput, { target: { value: 'usr_blocked' } });
    fireEvent.keyDown(excludeInput, { key: 'Enter' });
    expect(screen.getByText('usr_blocked')).toBeInTheDocument();
    fireEvent.change(excludeInput, { target: { value: 'usr_blocked_2' } });
    fireEvent.click(screen.getByRole('button', { name: /^Exclude$/i }));

    fireEvent.click(screen.getByRole('button', { name: /Add rule/i }));
    expect(screen.getByText('Rule 1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Add rule/i }));
    const removeRuleBtns = screen.queryAllByLabelText(/Remove rule/i);
    if (removeRuleBtns.length > 0) fireEvent.click(removeRuleBtns[removeRuleBtns.length - 1]);

    // Save changes via ReviewSaveModal
    fireEvent.click(screen.getByRole('button', { name: /Review & save/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    // Production requires comment if critical/requireComments is set; fill comment safely
    const commentBox = screen.queryByLabelText(/Audit log comment/i);
    if (commentBox) {
      fireEvent.change(commentBox, { target: { value: 'Updated QA segment' } });
    }
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Save segment$/i }));
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Delete the created segment
    fireEvent.click(screen.getByLabelText(/Delete QA Testers/i));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    const delComment = screen.queryByLabelText(/Audit log comment/i);
    if (delComment) {
      fireEvent.change(delComment, { target: { value: 'Cleanup QA segment' } });
    }
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Delete segment$/i }));
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});

describe('ContextsView', () => {
  it('filters contexts by kind and search, sets an override, and adds a sandbox context with JSON validation', async () => {
    renderWithWorkspace(
      <>
        <ContextsView />
        <ReviewSaveModal />
      </>
    );

    expect(await screen.findByRole('heading', { name: /^Contexts$/i })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText(/Evaluated feature flags/i)).toBeInTheDocument();
    });

    // Filter by kind and search
    fireEvent.click(screen.getByRole('button', { name: /^organization$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^All$/i }));
    const searchInput = screen.getByLabelText('Search contexts');
    fireEvent.change(searchInput, { target: { value: 'no-such-ctx-xyz' } });
    expect(screen.getByText(/No contexts found/i)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Clear context search'));

    // Set individual context override via select -> opens ReviewSaveModal
    const overrideSelects = screen.getAllByLabelText(/^Override /i);
    fireEvent.change(overrideSelects[0], { target: { value: '0' } });
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

    // Add sandbox context modal
    fireEvent.click(screen.getByRole('button', { name: /Add context/i }));
    expect(screen.getByRole('heading', { name: /Add sandbox context/i })).toBeInTheDocument();
    const kindSelect = screen.queryByDisplayValue('user');
    if (kindSelect) {
      fireEvent.change(kindSelect, { target: { value: 'organization' } });
      fireEvent.change(kindSelect, { target: { value: 'user' } });
    }
    fireEvent.change(screen.getByPlaceholderText('usr_jane_doe'), { target: { value: 'usr_test_99' } });
    fireEvent.change(screen.getByPlaceholderText('Jane Doe'), { target: { value: 'Test Ninety Nine' } });

    const attrsTextarea = screen.getByDisplayValue(/acme-commerce/i);
    fireEvent.change(attrsTextarea, { target: { value: '[1,2,3]' } });
    fireEvent.click(screen.getAllByRole('button', { name: /Add context/i })[1]);
    expect(screen.getByText(/Attributes must be a JSON object/i)).toBeInTheDocument();

    fireEvent.change(attrsTextarea, { target: { value: '{bad' } });
    fireEvent.click(screen.getAllByRole('button', { name: /Add context/i })[1]);
    expect(screen.getByText(/Attributes must be valid JSON/i)).toBeInTheDocument();

    fireEvent.change(attrsTextarea, { target: { value: '{"plan":"pro"}' } });
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /Add context/i })[1]);
    });
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: /Add sandbox context/i })).not.toBeInTheDocument();
    });
    expect(await screen.findByRole('heading', { name: 'Test Ninety Nine' })).toBeInTheDocument();

    // Refresh contexts list
    const refreshCtxBtn = screen.queryByRole('button', { name: /Refresh/i });
    if (refreshCtxBtn) fireEvent.click(refreshCtxBtn);
  });
});

describe('ProjectsEnvsView', () => {
  it('manages projects, environments, guardrails, and SDK key reveal/copy/rotate', async () => {
    function ProjectsHarness() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open New Project
          </button>
          <ProjectsEnvsView createProjectOpen={open} onCloseCreateProject={() => setOpen(false)} />
          <ReviewSaveModal />
        </>
      );
    }

    renderWithWorkspace(<ProjectsHarness />);
    expect(await screen.findByRole('heading', { name: /Projects & environments/i })).toBeInTheDocument();
    expect(await screen.findByText('Core Commerce Platform')).toBeInTheDocument();

    // Refresh projects button
    fireEvent.click(screen.getByRole('button', { name: /^Refresh$/i }));

    // Reveal, copy, and rotate SDK / mobile keys
    const sdkRevealBtns = screen.getAllByLabelText('Toggle SDK key visibility');
    fireEvent.click(sdkRevealBtns[0]);
    const mobRevealBtns = screen.getAllByLabelText('Toggle mobile key visibility');
    fireEvent.click(mobRevealBtns[0]);
    const sdkCopyBtns = screen.getAllByLabelText('Copy SDK key');
    fireEvent.click(sdkCopyBtns[0]);
    const mobCopyBtns = screen.getAllByLabelText('Copy mobile key');
    fireEvent.click(mobCopyBtns[0]);
    const clientCopyBtns = screen.getAllByLabelText('Copy client-side ID');
    fireEvent.click(clientCopyBtns[0]);

    // Rotate SDK key (fill comment if required & confirm!) and Mobile key (cancel)
    const rotateBtns = screen.getAllByTitle('Reset Server-side SDK key');
    fireEvent.click(rotateBtns[0]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    const rotComment = screen.queryByLabelText(/Audit log comment/i);
    if (rotComment) fireEvent.change(rotComment, { target: { value: 'Routine key rotation' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Reset key|Rotate|Confirm/i }));
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    const rotateMobBtns = screen.getAllByTitle('Reset Mobile key');
    fireEvent.click(rotateMobBtns[0]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }));

    // Create a new project
    fireEvent.click(screen.getByText('Open New Project'));
    expect(screen.getByRole('heading', { name: /Create project/i })).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(/Billing & Subscriptions/i), {
      target: { value: 'Analytics Core' },
    });
    fireEvent.change(screen.getByPlaceholderText(/payments, core/i), {
      target: { value: 'data, bi' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Create project$/i }));
    });
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: /Create project/i })).not.toBeInTheDocument();
    });
    expect(await screen.findByText('Analytics Core')).toBeInTheDocument();

    // Add environment to Analytics Core (open, edit fields, checkboxes, and submit)
    const addEnvBtns = screen.getAllByRole('button', { name: /Add environment/i });
    fireEvent.click(addEnvBtns[addEnvBtns.length - 1]);
    expect(screen.getByRole('heading', { name: /Add environment/i })).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('QA Canary'), { target: { value: 'Canary' } });
    const ttlInput = screen.queryByDisplayValue('0');
    if (ttlInput) fireEvent.change(ttlInput, { target: { value: '15' } });
    fireEvent.click(screen.getByLabelText('Select color #7C3AED'));
    fireEvent.click(screen.getByLabelText(/Mark as critical environment/i));
    const reqModalCb = screen.queryByLabelText(/Require audit comments/i);
    if (reqModalCb) fireEvent.click(reqModalCb);
    const confirmModalCb = screen.queryByLabelText(/Require confirmation/i);
    if (confirmModalCb) fireEvent.click(confirmModalCb);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Create environment$/i }));
    });
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: /Add environment/i })).not.toBeInTheDocument();
    });

    // Toggle guardrail checkboxes (Critical & Require comments -> confirm on non-critical)
    const criticalCheckboxes = screen.getAllByLabelText('Critical');
    fireEvent.click(criticalCheckboxes[criticalCheckboxes.length - 1]);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    const guardComment = screen.queryByLabelText(/Audit log comment/i);
    if (guardComment) fireEvent.change(guardComment, { target: { value: 'Update guardrail' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Save|Update|Confirm/i }));
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Switch to project
    const switchBtns = screen.queryAllByRole('button', { name: /Switch to project/i });
    if (switchBtns[0]) fireEvent.click(switchBtns[0]);

    // Delete environment Canary (confirm!)
    const delEnvBtn = screen.getByLabelText('Delete environment Canary');
    fireEvent.click(delEnvBtn);
    const delEnvDialog = await screen.findByRole('dialog');
    const delEnvComment = screen.queryByLabelText(/Audit log comment/i);
    if (delEnvComment) fireEvent.change(delEnvComment, { target: { value: 'Cleanup env' } });
    await act(async () => {
      const btns = delEnvDialog.querySelectorAll('button');
      const confirmBtn = Array.from(btns).find((b) => /Delete environment/i.test(b.textContent || ''));
      if (confirmBtn) fireEvent.click(confirmBtn);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    // Delete project Analytics Core (confirm!)
    const delProjBtn = screen.getByLabelText('Delete project Analytics Core');
    fireEvent.click(delProjBtn);
    const delProjDialog = await screen.findByRole('dialog');
    await act(async () => {
      const btns = delProjDialog.querySelectorAll('button');
      const confirmBtn = Array.from(btns).find((b) => /Delete project/i.test(b.textContent || ''));
      if (confirmBtn) fireEvent.click(confirmBtn);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
