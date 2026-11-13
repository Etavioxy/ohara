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
</script>

<span class="rounded border border-neutral-700 px-2 py-0.5 text-xs text-neutral-300">
  {labels[connection.state]} · rev {connection.lastConfirmedRevision}
</span>
