<script lang="ts">
    import type { SyncedVaultInfo } from "~/services/SyncedVaultService";
    import { i18n } from "~/lib/i18n";

    type Props = {
        id: string;
        vaultInfos: Pick<SyncedVaultInfo, 'guid' | 'name'>[];
        /** Guid of the selected vault, or 'all' if {@link includeAll} is set. */
        value: string;
        onSelect: (value: string) => void;
        /** Offer an entry for all vaults. */
        includeAll?: boolean;
        disabled?: boolean;
    };

    let { id, vaultInfos, value, onSelect, includeAll = false, disabled = false }: Props = $props();
</script>

<select
    {id}
    {value}
    {disabled}
    aria-label={i18n.getMessage('select_vault')}
    onchange={(event) => onSelect(event.currentTarget.value)}
    class="select select-bordered max-w-[min(20rem,100%)] !h-8 !min-h-0 dark:bg-neutral disabled:opacity-70 px-1 border border-gray-300 rounded-lg"
>
    {#if includeAll}
        <option value="all">{i18n.getMessage('all_vaults')}</option>
    {/if}
    {#each vaultInfos as info (info.guid)}
        <option value={info.guid}>{info.name}</option>
    {/each}
</select>
