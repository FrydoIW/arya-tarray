"use client";


import { useState } from "react";
import { RotateCcw, Play } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { PageHeader } from "@/components/ui/PageHeader";
import { EventCodeMatchingRule } from "./EventCodeMatchingRule";
import { EventCodeSummary } from "./EventCodeSummary";
import { EventCodeTable } from "./EventCodeTable";
import { EventCampaignSection } from "./EventCampaignSection";
import { EventCodeChildSection } from "./EventCodeChildSection";
import { ItemSaleInventorySection } from "./ItemSaleInventorySection";
import { EventTimeRuleSection } from "./EventTimeRuleSection";
import { BulkUploadEventCodesModal } from "./BulkUploadEventCodesModal";
import { getEventCodeTemplate } from "../api/event-code.api";
import { useEventCodes } from "../hooks/useEventCodes";
import type { EventCodeInput } from "../types";
import styles from "../styles/event-code.module.css";

export function EventCodeScreen() {
  const eventCodes = useEventCodes();
  const [sectionRefresh, setSectionRefresh] = useState(0);
  const bumpSections = () => setSectionRefresh(key => key + 1);
  const [executeOpen, setExecuteOpen] = useState(false);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [templateDownloading, setTemplateDownloading] = useState(false);
  const [templateError, setTemplateError] = useState("");

  function addRow() {
    eventCodes.setSearch("");
    eventCodes.setStatusFilter("ALL");
    eventCodes.addDraft();
  }

  async function downloadTemplate() {
    setTemplateDownloading(true);
    setTemplateError("");
    try {
      const result = await getEventCodeTemplate();
      const url = URL.createObjectURL(result.blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = result.fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (error) {
      setTemplateError(error instanceof Error ? error.message : "Unable to download the Event Code template.");
      throw error;
    } finally {
      setTemplateDownloading(false);
    }
  }

  function stageBulkDrafts(inputs: EventCodeInput[]) {
    eventCodes.setSearch("");
    eventCodes.setStatusFilter("ALL");
    return eventCodes.addBulkDrafts(inputs);
  }

  return (
    <div className={`${styles.page} page-stack`}>
      <PageHeader
        breadcrumb={["Configuration", "Event Code"]}
        title="Event Code"
        description="Maintain Event Codes, event types, and historical profit starting points."
        actions={(
          <>
            <Button
              type="button"
              variant="secondary"
              icon={<RotateCcw size={16} />}
              onClick={eventCodes.clearChanges}
              disabled={!eventCodes.canClear}
            >
              Clear
            </Button>
            <Button
              type="button"
              icon={<Play size={16} />}
              onClick={() => {
                if (eventCodes.prepareExecute()) setExecuteOpen(true);
              }}
              disabled={!eventCodes.canExecute}
              title={eventCodes.dirty ? eventCodes.validationError || undefined : "Stage changes first"}
            >
              {eventCodes.saving ? "Executing..." : "Execute Event Codes"}
            </Button>
          </>
        )}
      />

      {eventCodes.message ? <div className="ui-alert ui-alert-success">{eventCodes.message}</div> : null}
      {eventCodes.error ? <div className="ui-alert ui-alert-error">{eventCodes.error}</div> : null}
      {templateError ? <div className="ui-alert ui-alert-error">{templateError}</div> : null}

      <EventCodeSummary {...eventCodes.summary} />
      <EventCodeMatchingRule />

      <EventCodeTable
        items={eventCodes.items}
        search={eventCodes.search}
        statusFilter={eventCodes.statusFilter}
        mode={eventCodes.mode}
        loading={eventCodes.loading}
        disabled={eventCodes.saving}
        reloadDisabled={!eventCodes.canReload}
        templateDownloading={templateDownloading}
        onSearchChange={eventCodes.setSearch}
        onStatusFilterChange={eventCodes.setStatusFilter}
        onModeChange={eventCodes.changeMode}
        onDownloadTemplate={() => void downloadTemplate().catch(() => undefined)}
        onBulkUpload={() => setBulkOpen(true)}
        onReload={() => void eventCodes.refresh()}
        onCellChange={eventCodes.updateCell}
        onDelete={eventCodes.removeRow}
        totalCount={eventCodes.allItems.length}
        onAdd={addRow}
      />
      <EventCodeChildSection eventCodes={eventCodes.persistedItems} masterDirty={eventCodes.dirty}
        refreshKey={sectionRefresh}
        onSaved={() => { void eventCodes.refresh(); bumpSections(); }} />
      <EventCampaignSection eventCodes={eventCodes.persistedItems} masterDirty={eventCodes.dirty} refreshKey={sectionRefresh} />
      <ItemSaleInventorySection eventCodes={eventCodes.persistedItems} masterDirty={eventCodes.dirty}
        refreshKey={sectionRefresh} onSaved={bumpSections} />
      <EventTimeRuleSection eventCodes={eventCodes.persistedItems} masterDirty={eventCodes.dirty}
        refreshKey={sectionRefresh} onSaved={bumpSections} />
      <BulkUploadEventCodesModal
        open={bulkOpen}
        stagedCodes={eventCodes.allItems.filter((item) => item.isDraft).map((item) => item.code)}
        onClose={() => setBulkOpen(false)}
        onDownloadTemplate={downloadTemplate}
        onStage={stageBulkDrafts}
      />
      <ConfirmDialog
        open={executeOpen}
        title="Confirm Event Code Execute"
        message="Save the staged Event Code changes? Campaigns and Time Rules remain separate."
        confirmLabel="Execute Event Codes"
        loading={eventCodes.saving}
        onCancel={() => setExecuteOpen(false)}
        onConfirm={async () => {
          await eventCodes.executeChanges();
          bumpSections();
          setExecuteOpen(false);
        }}
      />
    </div>
  );
}
