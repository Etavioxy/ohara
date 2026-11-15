<script lang="ts">
  import type { WorkspaceViewModel } from "../../link/view-model.ts";

  interface Props {
    connection: WorkspaceViewModel["connection"];
  }

  let { connection }: Props = $props();

  const labels: Record<WorkspaceViewModel["connection"]["state"], string> = {
    connecting: "connecting",
    live: "live",
    reconnecting: "reconnecting",
    offline: "offline",
  };

  /** Connection state is a separate scale from execution state. */
  const tokens: Record<WorkspaceViewModel["connection"]["state"], string> = {
    connecting: "var(--color-connection-degraded)",
    live: "var(--color-connection-live)",
    reconnecting: "var(--color-connection-degraded)",
    offline: "var(--color-connection-offline)",
  };
</script>

<span
  class="flex items-center gap-2 rounded border px-2 py-0.5 text-[length:var(--text-sm)]"
  style="border-color: var(--color-border); color: var(--color-text)"
>
  <span aria-hidden="true" style={`color: ${tokens[connection.state]}`}>●</span>
  <span>{labels[connection.state]}</span>
  <!--
    The confirmed position is a diagnostic, not something a reader needs by
    default; it is named rather than shown as a bare number.
  -->
  <span style="color: var(--color-text-muted)" title="Last confirmed position">
    {connection.lastConfirmedRevision} confirmed
  </span>
</span>
