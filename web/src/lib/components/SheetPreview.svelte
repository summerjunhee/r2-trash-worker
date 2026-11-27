<script lang="ts">
	import { MAX_COLUMNS, MAX_ROWS, type Sheet } from '../office/xlsx';

	let { sheets }: { sheets: Sheet[] } = $props();

	let current = $state(0);
	const sheet = $derived(sheets[current]);

	const letter = (index: number): string => (index >= 26 ? letter(Math.floor(index / 26) - 1) : '') + String.fromCharCode(65 + (index % 26));
</script>

<div class="book">
	{#if sheets.length > 1}
		<div class="tabs" role="group" aria-label="시트 선택">
			{#each sheets as item, index (index)}
				<button type="button" aria-pressed={current === index} onclick={() => (current = index)}>{item.name}</button>
			{/each}
		</div>
	{/if}

	<p class="note">
		값만 보여 줍니다. 서식과 차트는 보이지 않습니다.
		{#if sheet?.cut}앞의 {MAX_ROWS}행, {MAX_COLUMNS}열까지만 표시합니다.{/if}
	</p>

	{#if !sheet || sheet.rows.length === 0}
		<p class="note">이 시트에는 값이 없습니다.</p>
	{:else}
		<!-- 넓은 표는 이 안에서만 가로로 민다 -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="scroll" tabindex="0" role="region" aria-label="{sheet.name} 시트 내용">
			<table>
				<thead>
					<tr>
						<th></th>
						{#each sheet.rows[0] as _, column (column)}<th scope="col">{letter(column)}</th>{/each}
					</tr>
				</thead>
				<tbody>
					{#each sheet.rows as row, index (index)}
						<tr>
							<th scope="row">{index + 1}</th>
							{#each row as value, column (column)}<td>{value}</td>{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</div>

<style>
	.book {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.5rem;
		padding: 0.6rem 0.75rem 0.75rem;
	}

	.tabs {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
	}

	.tabs button {
		min-height: 2rem;
		padding: 0 0.75rem;
		border: 0;
		border-radius: var(--radius-control);
		background: var(--surface-3);
		color: var(--text-2);
		font-size: 0.8125rem;
		font-weight: 600;
		cursor: pointer;
	}

	.tabs button[aria-pressed='true'] {
		background: var(--accent-soft);
		color: var(--accent-ink);
	}

	.note {
		color: var(--text-2);
		font-size: 0.8125rem;
	}

	.scroll {
		max-height: 24rem;
		overflow: auto;
		border-radius: var(--radius-control);
		background: var(--surface);
	}

	table {
		border-collapse: collapse;
		font-size: 0.8125rem;
	}

	th,
	td {
		max-width: 16rem;
		padding: 0.35rem 0.7rem;
		border-bottom: 1px solid var(--line);
		overflow: hidden;
		text-align: left;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}

	th {
		color: var(--text-3);
		font-weight: 600;
	}

	thead th {
		position: sticky;
		top: 0;
		background: var(--surface);
	}
</style>
