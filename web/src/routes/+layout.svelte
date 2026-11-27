<script lang="ts">
	import '@fontsource-variable/jetbrains-mono';
	import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css';
	import '../app.css';
	import { onMount, untrack, type Snippet } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import FolderOpen from 'phosphor-svelte/lib/FolderOpen';
	import Recycle from 'phosphor-svelte/lib/Recycle';
	import Key from 'phosphor-svelte/lib/Key';
	import ListMagnifyingGlass from 'phosphor-svelte/lib/ListMagnifyingGlass';
	import SignOut from 'phosphor-svelte/lib/SignOut';
	import Trash from 'phosphor-svelte/lib/Trash';
	import ScopeNote from '../lib/components/ScopeNote.svelte';
	import ThemeToggle from '../lib/components/ThemeToggle.svelte';
	import TokenGate from '../lib/components/TokenGate.svelte';
	import ActivityPanel from '../lib/components/ActivityPanel.svelte';
	import { tasks } from '../lib/tasks.svelte';
	import { jobs } from '../lib/jobs.svelte';
	import { uploads } from '../lib/uploads.svelte';
	import { api } from '../lib/api';
	import { auth } from '../lib/auth.svelte';
	import Toasts from '../lib/components/Toasts.svelte';
	import { theme } from '../lib/theme.svelte';

	let { children }: { children: Snippet } = $props();

	const links = $derived([
		{ href: '/', label: '휴지통', icon: Trash },
		{ href: '/files', label: '파일 관리자', icon: FolderOpen },
		...(auth.admin
			? [
					{ href: '/keys', label: '접근 키', icon: Key },
					{ href: '/audit', label: '감사 기록', icon: ListMagnifyingGlass }
				]
			: [])
	]);

	// 접근 키와 감사 기록 화면은 운영자 전용이다. 주소로 바로 들어오면 휴지통으로 보낸다.
	const blocked = $derived(!auth.admin && ['/keys', '/audit'].some((path) => page.url.pathname.startsWith(path)));
	$effect(() => {
		if (auth.session && blocked) goto('/', { replaceState: true });
	});

	// 로그인하면(새로고침 포함) 진행 중인 작업을 이어서 보여 준다
	$effect(() => {
		if (auth.session?.token) untrack(() => jobs.load());
	});

	onMount(async () => {
		theme.init();
		if (!auth.session) return;
		// 버튼을 맞춰 보여 주기 위한 것이라 실패해도 그대로 둔다(권한 확인은 서버가 한다)
		const me = await api.me().catch(() => null);
		if (me && auth.session) auth.set({ ...me, token: auth.token });
	});
</script>

<svelte:window
	onbeforeunload={(event) => {
		// 작업 중에 탭을 닫으면 업로드가 끊기고, 여러 개를 처리하던 작업은 중간에 멈춘다
		if (uploads.busy || tasks.busy) event.preventDefault();
	}}
/>

{#if auth.session}
<a class="skip btn btn-primary" href="#main">본문으로 건너뛰기</a>

<div class="shell">
	<aside class="rail">
		<a class="brand" href="/" aria-label="R2 휴지통 홈">
			<span class="mark" aria-hidden="true"><Recycle size={20} weight="bold" /></span>
			<span class="name">R2 휴지통</span>
		</a>

		<nav class="nav" aria-label="주 메뉴">
			{#each links as link (link.href)}
				{@const Icon = link.icon}
				{@const current = link.href === '/' ? page.url.pathname === '/' : page.url.pathname.startsWith(link.href)}
				<a href={link.href} aria-current={current ? 'page' : undefined}>
					<Icon size={20} weight={current ? 'fill' : 'regular'} aria-hidden="true" />
					<span>{link.label}</span>
				</a>
			{/each}
		</nav>

		<div class="foot">
			<div class="activity-rail"><ActivityPanel /></div>
			<div class="scope"><ScopeNote /></div>
			<p class="who">
				{#if auth.session.role === 'admin'}
					운영자
				{:else}
					<span class="who-name">{auth.session.label}</span>
					<span class="who-access">{auth.session.access === 'read' ? '읽기 전용' : '읽기와 쓰기'}</span>
				{/if}
			</p>
			<div class="tools">
				<ThemeToggle />
				<button class="btn btn-quiet lock" type="button" title="로그아웃" onclick={() => {
					uploads.cancelAll();
					tasks.reset();
					jobs.reset();
					auth.clear();
					// 다음에 로그인하는 사람에게 보던 버킷과 경로가 남지 않게 한다
					goto('/', { replaceState: true });
				}}>
					<SignOut size={18} aria-hidden="true" />
					<span class="lock-text">로그아웃</span>
				</button>
			</div>
		</div>
	</aside>

	<main id="main" class="main">
		<div class="activity-inline"><ActivityPanel /></div>
		{#if !blocked}{@render children()}{/if}
		<div class="scope-inline"><ScopeNote /></div>
	</main>
</div>
{:else}
	<TokenGate />
{/if}

<Toasts />

<style>
	.skip {
		position: fixed;
		top: 0.75rem;
		left: 0.75rem;
		z-index: 60;
		transform: translateY(-200%);
	}

	.skip:focus-visible {
		transform: none;
	}

	.shell {
		--nav-h: 4.25rem;
		display: grid;
		grid-template-columns: var(--rail-width) minmax(0, 1fr);
		min-height: 100dvh;
	}

	.rail {
		position: sticky;
		top: 0;
		display: flex;
		flex-direction: column;
		gap: 1.75rem;
		height: 100dvh;
		padding: 1.25rem 1rem 1rem;
		background: var(--rail);
	}

	.brand {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		padding: 0.25rem 0.5rem;
		text-decoration: none;
	}

	.mark {
		display: grid;
		place-items: center;
		width: 2.1rem;
		height: 2.1rem;
		border-radius: var(--radius-control);
		background: var(--accent);
		color: var(--on-accent);
	}

	.name {
		font-weight: 700;
		letter-spacing: -0.02em;
	}

	.nav {
		display: grid;
		gap: 0.2rem;
	}

	.nav a {
		display: flex;
		align-items: center;
		gap: 0.7rem;
		min-height: 2.6rem;
		padding: 0 0.75rem;
		border-radius: var(--radius-control);
		color: var(--text-2);
		font-weight: 600;
		text-decoration: none;
		transition:
			background-color 160ms var(--ease),
			color 160ms var(--ease);
	}

	.nav a:hover {
		background: var(--surface-3);
		color: var(--text);
	}

	.nav a[aria-current='page'] {
		background: var(--accent-soft);
		color: var(--accent-ink);
	}

	.foot {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 0.9rem;
		margin-top: auto;
		justify-items: start;
	}

	.who {
		display: grid;
		max-width: 100%;
		padding: 0 0.25rem;
		font-size: 0.8125rem;
		font-weight: 600;
		overflow-wrap: anywhere;
	}

	.who-access {
		color: var(--text-2);
		font-weight: 400;
	}

	.activity-rail {
		justify-self: stretch;
		min-width: 0;
	}

	/* 좁은 화면에는 사이드바가 없어서 본문 위에 보여 준다 */
	.activity-inline {
		display: none;
		margin-bottom: 1.25rem;
	}

	.tools {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}

	.main {
		width: 100%;
		max-width: 78rem;
		padding: 2rem clamp(1rem, 3.2vw, 2.75rem) 3rem;
	}

	.scope-inline {
		display: none;
		margin-top: 2rem;
	}

	@media (max-width: 1023px) {
		.shell {
			grid-template-columns: minmax(0, 1fr);
			--toast-offset: calc(var(--nav-h) + 0.75rem);
		}

		.rail {
			z-index: 20;
			flex-direction: row;
			align-items: center;
			justify-content: space-between;
			gap: 1rem;
			height: auto;
			padding: 0.65rem 1rem;
		}

		.foot {
			grid-auto-flow: column;
			align-items: center;
			gap: 0.65rem;
			min-width: 0;
			margin-top: 0;
		}

		.tools {
			flex-wrap: nowrap;
		}

		.name {
			white-space: nowrap;
		}

		.who span {
			max-width: 100%;
			overflow: hidden;
			text-overflow: ellipsis;
			white-space: nowrap;
		}

		.who {
			grid-template-columns: minmax(0, 1fr);
			min-width: 0;
			white-space: nowrap;
			text-align: right;
			justify-items: end;
			font-size: 0.75rem;
			line-height: 1.35;
		}

		.scope,
		.activity-rail {
			display: none;
		}

		.activity-inline {
			display: block;
		}

		.activity-inline:empty {
			display: none;
		}

		.lock {
			width: 2.5rem;
			padding: 0;
		}

		.lock-text {
			position: absolute;
			width: 1px;
			height: 1px;
			margin: -1px;
			overflow: hidden;
			clip-path: inset(50%);
		}

		.nav {
			position: fixed;
			inset: auto 0 0;
			z-index: 20;
			grid-auto-flow: column;
			grid-auto-columns: 1fr;
			gap: 0.25rem;
			padding: 0.4rem 0.75rem calc(0.4rem + env(safe-area-inset-bottom));
			background: var(--rail);
			box-shadow: 0 -1px 0 var(--line);
		}

		.nav a {
			flex-direction: column;
			justify-content: center;
			gap: 0.15rem;
			min-height: 3.2rem;
			font-size: 0.75rem;
		}

		.main {
			padding-bottom: calc(var(--nav-h) + 2.5rem);
		}

		.scope-inline {
			display: block;
		}
	}

	/* 좁은 폭에서는 로그인한 이름이 보이도록 서비스 이름을 표식만 남긴다 */
	@media (max-width: 479px) {
		.name {
			display: none;
		}
	}
</style>
