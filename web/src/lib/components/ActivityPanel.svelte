<script lang="ts">
	import X from 'phosphor-svelte/lib/X';
	import { clock } from '../clock.svelte';
	import { ago, duration, formatBytes } from '../format';
	import { jobs, jobTitle } from '../jobs.svelte';
	import type { Job } from '../api';
	import { tasks, type Task } from '../tasks.svelte';
	import { uploads, type Upload } from '../uploads.svelte';

	const percent = (u: Upload) => (u.size ? Math.min(100, Math.floor((u.sent / u.size) * 100)) : u.state === 'done' ? 100 : 0);

	// 평균 속도로 남은 시간을 어림한다. 처음 몇 초는 값이 크게 흔들려서 보여 주지 않는다.
	function speed(u: Upload) {
		if (!u.startedAt) return '';
		const seconds = (clock.now - u.startedAt) / 1000;
		if (seconds < 3 || !u.sent) return '';
		const rate = u.sent / seconds;
		return `${formatBytes(Math.round(rate))}/s, ${duration(((u.size - u.sent) / rate) * 1000)} 남음`;
	}

	function uploadStatus(u: Upload) {
		if (u.state === 'waiting') return '대기 중';
		if (u.state === 'sending') return `${formatBytes(u.sent)} / ${formatBytes(u.size)} (${percent(u)}%)`;
		if (u.state === 'finishing') return '마무리하는 중 (기존 파일 보관)';
		if (u.state === 'done') return '업로드 완료';
		if (u.state === 'canceled') return '취소됨';
		return `실패: ${u.error}`;
	}

	function taskStatus(t: Task) {
		const count = t.done === undefined ? '' : t.total ? `${t.done} / ${t.total}개` : `${t.done}개 처리`;
		const took = duration((t.endedAt ?? clock.now) - t.startedAt);
		if (t.state === 'failed') return `실패: ${t.error}`;
		if (t.state === 'done') return [count, `${took} 걸림`].filter(Boolean).join(', ');
		return [count, `${took} 지남`].filter(Boolean).join(', ');
	}

	function jobStatus(j: Job) {
		if (j.status === 'preparing') return j.total ? `대상을 모으는 중 (${j.total}개)` : '대상을 모으는 중';
		// 파일 하나는 개수 대신 지난 시간을 보여 준다
		const count = j.total === 1 ? '' : `${j.done} / ${j.total}개`;
		const failed = j.failed ? `, ${j.failed}개 실패` : '';
		if (j.status === 'done') {
			if (j.error && !j.failed) return `중단: ${j.error}`;
			if (j.failed && j.total === 1) return `실패: ${j.error}`;
			return `${count ? `${count}${failed}` : '완료'}, ${ago(new Date(j.createdAt).toISOString(), clock.now)}`;
		}
		const going = count || `${duration(clock.now - j.createdAt)} 지남`;
		return `${going}${failed}. 탭을 닫아도 계속됩니다`;
	}

	const stoppable = (u: Upload) => u.state === 'waiting' || u.state === 'sending';
	const any = $derived(uploads.items.length + tasks.items.length + jobs.items.length > 0);
	const busy = $derived(uploads.busy || tasks.busy || jobs.busy);

	function clear() {
		uploads.clear();
		tasks.clear();
		jobs.clear();
	}
</script>

{#if any}
	<section class="activity panel" aria-label="작업 진행 상황">
		<div class="head">
			<h2>{busy ? '진행 중' : '작업 결과'}</h2>
			{#if !busy}
				<button class="btn btn-quiet" type="button" onclick={clear}>지우기</button>
			{/if}
		</div>
		<ul>
			{#each jobs.items as job (job.id)}
				<li class:failed={job.failed > 0 || (job.status === 'done' && !!job.error)}>
					<div class="text">
						<strong>{jobTitle(job)}</strong>
						<span class="name mono">{job.label}</span>
						<span class="status num">{jobStatus(job)}</span>
						{#if job.status !== 'done'}
							{@const counting = job.status === 'preparing' || job.total < 2}
							<progress max={counting ? undefined : job.total} value={counting ? undefined : job.done + job.failed} aria-label="{jobTitle(job)} 진행"></progress>
						{/if}
					</div>
				</li>
			{/each}
			{#each tasks.items as task (task.id)}
				<li class:failed={task.state === 'failed'}>
					<div class="text">
						<strong>{task.title}</strong>
						<span class="name mono">{task.target}</span>
						<span class="status num">{taskStatus(task)}</span>
						{#if task.state === 'running'}
							<!-- 전체를 모르면 값 없는 progress 로 두어 움직이는 막대가 된다 -->
							<progress max={task.total || undefined} value={task.total ? task.done : undefined} aria-label="{task.title} 진행"></progress>
						{/if}
					</div>
				</li>
			{/each}
			{#each uploads.items as item (item.id)}
				<li class:failed={item.state === 'failed'}>
					<div class="text">
						<strong>업로드</strong>
						<span class="name mono">{item.bucket}/{item.key}</span>
						<span class="status num">{uploadStatus(item)}</span>
						{#if item.state === 'sending'}
							<span class="status num">{speed(item)}</span>
							<progress max="100" value={percent(item)} aria-label="{item.key} 업로드 진행률"></progress>
						{:else if item.state === 'finishing'}
							<progress aria-label="{item.key} 마무리 중"></progress>
						{/if}
					</div>
					{#if stoppable(item)}
						<button class="btn btn-quiet btn-icon" type="button" aria-label="{item.key} 업로드 취소" title="업로드 취소" onclick={() => uploads.cancel(item.id)}>
							<X size={16} aria-hidden="true" />
						</button>
					{/if}
				</li>
			{/each}
		</ul>
	</section>
{/if}

<style>
	.activity {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.4rem;
		min-width: 0;
		padding: 0.6rem 0.7rem 0.7rem;
	}

	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		min-height: 2rem;
	}

	h2 {
		font-size: 0.8125rem;
		font-weight: 650;
	}

	ul {
		display: grid;
		gap: 0.7rem;
		max-height: min(16rem, 35dvh);
		margin: 0;
		padding: 0;
		overflow-y: auto;
		list-style: none;
	}

	li {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		font-size: 0.75rem;
		line-height: 1.5;
	}

	.text {
		display: grid;
		flex: 1;
		grid-template-columns: minmax(0, 1fr);
		min-width: 0;
	}

	.name {
		overflow-wrap: anywhere;
		font-size: 0.6875rem;
	}

	.status {
		color: var(--text-2);
	}

	.failed .status {
		color: var(--danger-ink);
	}

	progress {
		width: 100%;
		height: 0.35rem;
		margin-top: 0.25rem;
		border: 0;
		border-radius: var(--radius-pill);
		overflow: hidden;
		appearance: none;
		background: var(--surface-3);
	}

	progress::-webkit-progress-bar {
		background: var(--surface-3);
	}

	progress::-webkit-progress-value {
		background: var(--accent);
	}

	progress::-moz-progress-bar {
		background: var(--accent);
	}

	/* 값이 없을 때(얼마나 남았는지 모를 때)는 막대가 좌우로 흐른다 */
	progress:indeterminate {
		background: linear-gradient(90deg, var(--surface-3) 30%, var(--accent) 50%, var(--surface-3) 70%);
		background-size: 200% 100%;
		animation: flow 1.4s linear infinite;
	}

	progress:indeterminate::-webkit-progress-bar {
		background: transparent;
	}

	progress:indeterminate::-moz-progress-bar {
		background: transparent;
	}

	@keyframes flow {
		from {
			background-position: 100% 0;
		}
		to {
			background-position: -100% 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		progress:indeterminate {
			animation: none;
		}
	}
</style>
