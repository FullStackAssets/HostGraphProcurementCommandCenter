/**
 * Design reminder: industrial neo-noir command center. The pilot page is the only commerce surface and links out to Stripe payment links.
 */
import { ArrowUpRight, ClipboardList, FileText, Info, Mail, Repeat } from 'lucide-react';
import { SectionHeading, Surface } from '@/components/dashboard-primitives';
import { Button } from '@/components/ui/button';

const SETUP_LINK = 'https://buy.stripe.com/3cI14pbtP3RG3254yqes00o';
const MONITORING_LINK = 'https://buy.stripe.com/5kQ00leG1ag4byBc0Ses002';
const CONTACT_EMAIL = 'hello@fullstackassets.com';

const deliverables = [
  {
    icon: ClipboardList,
    title: 'Written scope before payment',
    body: 'The scope of the pilot is agreed in writing with you before you pay anything.',
  },
  {
    icon: FileText,
    title: 'Setup using your own invoices',
    body: 'We load your own vendor invoices to build the baseline for your margin-gap reporting.',
  },
  {
    icon: Repeat,
    title: 'Monthly monitoring',
    body: 'After setup, margin-gap monitoring continues each month as a recurring subscription.',
  },
];

const coverage = ['Contract drift', 'Yield loss', 'Missing credits', 'Reorder timing'];

export default function PilotPage() {
  return (
    <div className="mx-auto max-w-[1100px] space-y-6">
      <header className="border-b border-white/7 pb-6">
        <p className="font-mono text-[11px] uppercase tracking-[0.28em] text-zinc-500">Paid pilot</p>
        <h1 className="mt-4 text-3xl font-semibold tracking-[-0.045em] text-white sm:text-4xl">
          HostGraph Margin Leak Monitor
        </h1>
        <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-400">
          Procurement margin-gap reporting for restaurant operators. We compare what you paid vendors against what
          you should have paid, and report the gaps so you can act on them.
        </p>
        <ul className="mt-4 flex flex-wrap gap-2 text-[10px] uppercase tracking-[0.16em] text-slate-400">
          {coverage.map((item) => (
            <li key={item} className="rounded-full border border-white/8 bg-white/[0.025] px-3 py-2">
              {item}
            </li>
          ))}
        </ul>
      </header>

      <div
        role="note"
        className="flex items-start gap-3 rounded-2xl border border-cyan-400/20 bg-cyan-400/10 px-4 py-3 text-sm text-cyan-100"
      >
        <Info className="mt-0.5 size-4 shrink-0" />
        <div>
          <p className="font-medium">The dashboard runs on sample data</p>
          <p className="mt-1 text-cyan-100/80">
            The dashboard elsewhere in this app runs on SAMPLE (mock) data until your invoices are loaded. Figures
            you see there are not your results and are not verified savings.
          </p>
        </div>
      </div>

      <Surface>
        <SectionHeading
          eyebrow="What you get"
          title="Scope first, then setup, then monitoring"
          description="Nothing is charged until you have seen the written scope."
        />
        <div className="mt-6 grid gap-4 md:grid-cols-3">
          {deliverables.map(({ icon: Icon, title, body }) => (
            <article key={title} className="rounded-2xl border border-white/8 bg-white/[0.025] p-5">
              <span className="flex size-10 items-center justify-center rounded-xl border border-violet-400/20 bg-violet-400/[0.06] text-violet-200">
                <Icon className="size-5" />
              </span>
              <h3 className="mt-4 text-sm font-medium text-white">{title}</h3>
              <p className="mt-2 text-xs leading-5 text-slate-400">{body}</p>
            </article>
          ))}
        </div>
      </Surface>

      <Surface>
        <SectionHeading
          eyebrow="Pricing"
          title="Choose how to start"
          description="Both buttons open a Stripe-hosted payment page in a new tab."
        />
        <div className="mt-6 grid gap-4 md:grid-cols-2">
          <article className="flex flex-col rounded-2xl border border-white/8 bg-white/[0.025] p-5">
            <h3 className="text-lg font-semibold text-white">Setup</h3>
            <p className="mt-2 font-mono text-2xl text-white">
              $299 <span className="text-sm text-slate-400">one-time</span>
            </p>
            <p className="mt-2 text-xs leading-5 text-slate-400">Then $199/month for monitoring.</p>
            <Button asChild className="mt-6">
              <a href={SETUP_LINK} target="_blank" rel="noopener noreferrer">
                Start setup — $299 <ArrowUpRight />
              </a>
            </Button>
          </article>
          <article className="flex flex-col rounded-2xl border border-white/8 bg-white/[0.025] p-5">
            <h3 className="text-lg font-semibold text-white">Monthly monitoring</h3>
            <p className="mt-2 font-mono text-2xl text-white">
              $199 <span className="text-sm text-slate-400">/month</span>
            </p>
            <p className="mt-2 text-xs leading-5 text-slate-400">Monitoring subscription only.</p>
            <Button asChild variant="outline" className="mt-6">
              <a href={MONITORING_LINK} target="_blank" rel="noopener noreferrer">
                Subscribe — $199/month <ArrowUpRight />
              </a>
            </Button>
          </article>
        </div>
      </Surface>

      <Surface className="flex flex-wrap items-center gap-3 text-sm text-slate-300">
        <Mail className="size-4 text-slate-400" />
        <span>Questions before you buy?</span>
        <a className="text-cyan-300 underline-offset-4 hover:underline" href={`mailto:${CONTACT_EMAIL}`}>
          {CONTACT_EMAIL}
        </a>
      </Surface>
    </div>
  );
}
