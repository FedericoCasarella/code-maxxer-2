"use client";

/*
 * AI Chat / Agents – a chat with an orchestrating agent and a brief beside it, in a single file.
 * The thread shows the agent's answer and which agents are working; the library's Chat Composer sits at the bottom.
 * On the right, in the App Shell's work area (resizable, folds away, with tabs), a brief to fill in: selling angle,
 * palette and formats, then one button to generate; its files open in tabs of their own, in the shell's viewers.
 * Sits in the affectUI App Shell like AI Chat / Start; Button and Chat Composer from the library, icons from the
 * Hugeicons free set.
 */

import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  Activity01Icon,
  AiBrain01Icon,
  BubbleChatAddIcon,
  CheckListIcon,
  Image01Icon,
  Megaphone01Icon,
  MoreHorizontalIcon,
  PaintBoardIcon,
  Target02Icon,
  TShirtIcon,
  UserGroupIcon,
  InstagramIcon,
  TiktokIcon,
  Facebook01Icon,
  Calendar03Icon,
  Dollar01Icon,
  Location01Icon,
  CheckmarkCircle02Icon,
  ShoppingBag01Icon,
  SparklesIcon,
  PinIcon,
  PencilEdit02Icon,
  Share08Icon,
  Delete02Icon,
} from "@hugeicons/core-free-icons";
import { Button } from "@/components/affect/button-clean";
import { ChatComposer } from "@/components/affect/chat-composer-clean";
import { ChatMessages, recentChats, useChatThread, type ChatReply } from "@/components/assistant-home";
import { Switch } from "@/components/affect/switch-clean";
import { AppShell, ArtifactChips, Dropdown, EmptyState, Icon, Loading, Skeleton, fileGlyph, rove, useWorkArea, type AppShellProps, type ShellArtifact, type ShellChat, type WorkspaceSource } from "@/components/app-shell";

/** Sample content – replace with your own data */
/** The sidebar of AI Chat / Start, with this chat on top of the loose ones */
const sidebarChats: ShellChat[] = [{ id: "c-creative", title: "Generate on-brand creative" }, ...recentChats];

const agents = [
  { label: "Campaign manager", icon: Megaphone01Icon },
  { label: "Brand research", icon: Target02Icon },
  { label: "Creative pipeline", icon: PaintBoardIcon },
  { label: "Audience research", icon: UserGroupIcon },
  { label: "Creative direction", icon: AiBrain01Icon },
];

const angles = [
  { label: "Desire-driven", note: "The first warm evening", signal: 3 },
  { label: "Problem–solution", note: "Heat, itchy fabrics", signal: 2 },
  { label: "Social proof", note: "412 sold, top reviews", signal: 1 },
];
const palette = [
  { name: "Sand", hex: "#e3d9b8" },
  { name: "Olive", hex: "#e8b000" },
  { name: "Off-white", hex: "#f5f2e9" },
  { name: "Ink", hex: "#1f2328" },
];
const formats = [
  { label: "Feed", ratio: "1 / 1" },
  { label: "Story", ratio: "9 / 16" },
  { label: "Banner", ratio: "16 / 9" },
];
const sections = ["Brief", "Assets", "Activity"];
const ads = [
  { title: "The first warm evening", format: "Feed", channel: "Instagram", ratio: "1 / 1", bg: "#e3d9b8", ink: "#1f2328" },
  { title: "Made for July", format: "Story", channel: "TikTok", ratio: "1 / 1", bg: "#e8b000", ink: "#f5f2e9" },
  { title: "Linen, finally", format: "Feed", channel: "Instagram", ratio: "1 / 1", bg: "#f5f2e9", ink: "#1f2328" },
  { title: "412 people can't be wrong", format: "Story", channel: "Instagram", ratio: "1 / 1", bg: "#1f2328", ink: "#f5f2e9" },
  { title: "Breathe out", format: "Banner", channel: "Facebook", ratio: "1 / 1", bg: "#e6c24d", ink: "#1f2328" },
  { title: "Summer, unbuttoned", format: "Feed", channel: "TikTok", ratio: "1 / 1", bg: "#a3a77f", ink: "#1f2328" },
];
const audience = ["Women 25–34", "Urban", "Warm climates", "Linen & natural fabrics"];
const channels = [
  { label: "Instagram", note: "Feed and Stories", icon: InstagramIcon, on: true },
  { label: "TikTok", note: "Story format only", icon: TiktokIcon, on: true },
  { label: "Facebook", note: "Feed and Banner", icon: Facebook01Icon, on: false },
];
const details = [
  { label: "Launch", value: "Mon, Jun 2", icon: Calendar03Icon },
  { label: "Budget", value: "$2,400 / week", icon: Dollar01Icon },
  { label: "Markets", value: "US, UK, AU", icon: Location01Icon },
];
const chatTitle = "Generate on-brand creative";
const briefTitle = "Summer launch";
const product = { name: "Linen Overshirt", price: 89, sold: 412, tag: "Bestseller" };
/** The brief's files – they open in their own tab of the work area, in the App Shell's viewers */
const briefFiles = ["brand-guide.md", "launch-budget.csv", "product-photos"];
const photo = (shift: number) => [
  { x: 0, y: 0, w: 120, h: 80, r: 6, tone: "soft" as const },
  { x: 38 + shift, y: 14, w: 44, h: 54, r: 8, tone: "mid" as const },
  { x: 52 + shift, y: 14, w: 16, h: 10, r: 3, tone: "ink" as const },
];
const briefArtifacts: Record<string, ShellArtifact> = {
  "brand-guide.md": {
    updated: "Updated 3d ago",
    doc: {
      title: "Brand guide – summer",
      paragraphs: ["Warm, unhurried and a little sun-faded. We show the moment first and the product second; the copy talks like a friend who knows fabric."],
      bullets: ["Sand, olive, off-white and ink – nothing neon", "Real people outdoors, late light, no studio white", "Short lines; one idea per ad"],
    },
  },
  "launch-budget.csv": {
    updated: "Updated yesterday",
    table: [
      ["Channel", "Weekly", "Weeks", "Total"],
      ["Instagram", "1,200", "4", "=B2*C2"],
      ["TikTok", "800", "4", "=B3*C3"],
      ["Facebook", "400", "2", "=B4*C4"],
      ["Total", "=SUM(B2:B4)", "", "=SUM(D2:D4)"],
    ],
    sheet: { styles: { "4:0": { bold: true }, "1:3": { format: "currency" }, "2:3": { format: "currency" }, "3:3": { format: "currency" }, "4:3": { format: "currency", bold: true } } },
  },
  "product-photos": {
    updated: "3 items",
    files: [
      { name: "overshirt-front.png", size: 412_000, modified: "2026-11-04T10:12:00Z" },
      { name: "overshirt-back.png", size: 398_000, modified: "2026-11-04T10:14:00Z" },
      { name: "overshirt-detail.png", size: 276_000, modified: "2026-11-04T10:20:00Z" },
    ],
  },
  "overshirt-front.png": { updated: "2 days ago", image: photo(0) },
  "overshirt-back.png": { updated: "2 days ago", image: photo(-12) },
  "overshirt-detail.png": { updated: "2 days ago", image: photo(12) },
};
/** Suggested in a New tab of the work area: the brief's files */
const briefSources: WorkspaceSource[] = briefFiles.map((name) => ({ id: name, title: name, source: briefTitle || "Brief", mark: fileGlyph(name), artifact: name }));

const num = new Intl.NumberFormat("en-US");
// Whole dollars without cents, anything else with two decimals
const money = (n: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);
/** "1 ad", "1,284 ads" */
const count = (n: number, one: string, many: string) => `${num.format(n)} ${n === 1 ? one : many}`;

export type AgentChatScreenProps = Pick<AppShellProps, "onNavigate" | "workspace" | "user" | "className"> & {
  /** While the chat opens from history: its name, the thread (your message, the answer, the agents at work) and the brief show gray placeholders in the shape of the real ones; the composer stays, sending waits */
  loading?: boolean;
  /** No chat yet: the sidebar lists no chats, the thread shows an empty state with Start a chat (it calls onNavigate("New chat")), the brief, assets and activity are empty; sending waits */
  empty?: boolean;
};

const noArtifacts: Record<string, ShellArtifact> = {};

/** A gray bar centered in the text line it stands in for – the line keeps its height (1lh, or the given one) */
const Line = ({ width, bar = 10, height }: { width: number | string; bar?: number; height?: number }) => (
  <em className="ui-acs-line" style={height ? { height } : undefined}>
    <Skeleton width={width} height={bar} />
  </em>
);
/** Line widths while the chat loads – fixed, the counts of the sample's first view */
const skel = {
  answer: [["72%"], ["97%", "58%"], ["94%", "36%"]],
  agents: [106, 92, 104, 112, 113],
  angles: [[96, 128], [118, 112], [84, 120]],
  audience: [72, 34, 84, 132],
  channels: [[64, 104], [46, 98], [64, 100]],
  // As wide as the sample's names (Sand, Olive, Off-white, Ink · Feed, Story, Banner), so the two halves wrap the same way
  swatches: [29, 29, 53, 22],
  formats: [
    { label: 28, w: 24, h: 24 },
    { label: 30, w: 14, h: 24 },
    { label: 40, w: 36, h: 20 },
  ],
  details: [[46, 72], [48, 90], [52, 70]],
  files: [84, 100, 86],
  activity: [[150, 56], [190, 60], [176, 60], [150, 64], [160, 64]],
};

export function AgentChatScreen({ loading, empty: emptyProp, ...props }: AgentChatScreenProps) {
  // Loading wins when both are on
  const empty = !!emptyProp && !loading;
  const [angle, setAngle] = useState(angles[0]?.label ?? "");
  const [section, setSection] = useState(sections[0]);
  const [pinned, setPinned] = useState(false);
  const [generated, setGenerated] = useState<"no" | "busy" | "yes">("no");
  const thread = useRef<HTMLDivElement>(null);
  const briefRef = useRef<HTMLDivElement>(null);

  // Prepared answers of the orchestrator – they pick up the angle chosen in the brief
  const chat = useChatThread((prompt): ChatReply => ({
    steps: [
      { kind: "step", label: "Reading the brief" },
      { kind: "step", label: "Checking 412 orders of the Linen Overshirt" },
      { kind: "step", label: "Lining up the creative pipeline" },
    ],
    paragraphs: /angle|desire|problem|proof/i.test(prompt)
      ? [
          `Good call. I'll go with ${angle.toLowerCase()} – it fits the bestseller and the summer launch.`,
          "Copy will lead with the moment, the product follows; every ad ends on the same offer.",
          "Hit Generate ads in the brief when you're ready – six ads take about two minutes.",
        ]
      : [
          `Noted: “${prompt}”. I've added it to the brief for the creative pipeline.`,
          `The angle stays ${angle.toLowerCase()}; Brand research is checking that the copy stays on brand.`,
          "Anything else before I generate the ads?",
        ],
  }));

  const generate = () => {
    if (generated === "busy") return;
    setGenerated("busy");
    window.setTimeout(() => {
      setGenerated("yes");
      setSection("Assets");
      // The Generate button goes with the Brief section – the focus moves to the Assets tab instead of the page
      window.setTimeout(() => {
        const at = document.activeElement;
        if (!at || at === document.body) briefRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
      });
    }, 1600);
  };

  const [active, setActive] = useState(() => new Set(channels.filter((c) => c.on).map((c) => c.label)));
  const toggle = (label: string) =>
    setActive((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });

  // The brief: its sections, assets and activity – shown in the work area on the right
  const brief = (
    <div ref={briefRef} className="ui-as-brief">
      <div className="ui-as-brief__seg" role="tablist" aria-label="Brief sections" onKeyDown={(e) => rove(e, sections, section, setSection)}>
        {sections.map((s) => (
          <button key={s} type="button" role="tab" aria-selected={section === s} tabIndex={section === s ? 0 : -1} onClick={() => setSection(s)}>
            {s}
          </button>
        ))}
      </div>

      {section === "Brief" && loading && (
        <Loading label="Loading brief" className="ui-as-brief__panel ui-acs-brief" key="brief-skel">
          <div className="ui-as-brief__product" data-skel="">
            <Skeleton width={40} height={40} radius={10} />
            <span className="ui-as-brief__pinfo">
              <Line width={104} height={20} />
              <Line width={150} bar={8} />
            </span>
            <Skeleton width={72} height={20} radius={999} />
          </div>
          <BriefSection label="Selling angle">
            <div className="ui-as-brief__card">
              {skel.angles.map(([a, b], i) => (
                <div key={i} className="ui-as-brief__option" data-skel="">
                  <Skeleton width={14} height={14} radius="50%" />
                  <span className="ui-as-brief__name">
                    <Line width={a} height={18} />
                    <Line width={b} bar={8} height={17} />
                  </span>
                  <Skeleton width={13} height={11} radius={2} />
                </div>
              ))}
            </div>
          </BriefSection>
          <BriefSection label="Audience">
            <div className="ui-as-brief__card">
              <div className="ui-as-brief__pills">
                {skel.audience.map((w, i) => (
                  <span key={i} data-skel="">
                    <Line width={w} bar={8} />
                  </span>
                ))}
              </div>
            </div>
          </BriefSection>
          <BriefSection label="Channels">
            <div className="ui-as-brief__card">
              {skel.channels.map(([a, b], i) => (
                <div key={i} className="ui-as-brief__channel" data-skel="">
                  <Skeleton width={16} height={16} radius={4} />
                  <span className="ui-as-brief__name">
                    <Line width={a} height={18} />
                    <Line width={b} bar={8} height={17} />
                  </span>
                  <Skeleton width={26} height={16} radius={999} />
                </div>
              ))}
            </div>
          </BriefSection>
          <section className="ui-as-brief__section ui-as-brief__card ui-as-brief__section--split">
            <div>
              <span className="ui-as-brief__label">Palette</span>
              <div className="ui-as-brief__swatches" data-skel="">
                {skel.swatches.map((w, i) => (
                  <span key={i}>
                    <Skeleton width={22} height={22} radius="50%" />
                    <Line width={w} bar={8} height={16} />
                  </span>
                ))}
              </div>
            </div>
            <div>
              <span className="ui-as-brief__label">Formats</span>
              <div className="ui-as-brief__formats" data-skel="">
                {skel.formats.map((f, i) => (
                  <span key={i}>
                    <Skeleton width={f.w} height={f.h} radius={4} />
                    <Line width={f.label} bar={8} height={16} />
                  </span>
                ))}
              </div>
            </div>
          </section>
          <BriefSection label="Details">
            <div className="ui-as-brief__card">
              <dl className="ui-as-brief__details">
                {skel.details.map(([a, b], i) => (
                  <div key={i} data-skel="">
                    <dt>
                      <Skeleton width={14} height={14} radius={4} />
                      <Line width={a} />
                    </dt>
                    <dd>
                      <Line width={b} />
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </BriefSection>
          <BriefSection label="Files">
            <div className="ui-acs-files">
              {skel.files.map((w, i) => (
                <span key={i} className="ui-acs-file" data-skel="">
                  <Skeleton width={14} height={14} radius={4} />
                  <Skeleton width={w} height={8} />
                </span>
              ))}
            </div>
          </BriefSection>
          <div className="ui-as-brief__go">
            {/* The count of ads comes with the data */}
            <span className="ui-as-brief__tags" data-skel="">
              <Skeleton width={46} height={24} radius={999} />
              <Skeleton width={54} height={24} radius={999} />
            </span>
            <Button size="sm" disabled>
              Generate ads
            </Button>
          </div>
        </Loading>
      )}

      {empty && (
        <div className="ui-as-brief__panel" key={`empty-${section}`}>
          {section === "Brief" ? (
            <EmptyState bare icon={CheckListIcon} title="No brief yet" text="Tell the orchestrator what to make – it fills in the angle, palette and formats here." />
          ) : section === "Assets" ? (
            <EmptyState bare icon={Image01Icon} title="No assets yet" text="Ads you generate from the brief show up here." />
          ) : (
            <EmptyState bare icon={Activity01Icon} title="No activity yet" text="What the agents do for this brief shows up here." />
          )}
        </div>
      )}

      {section === "Brief" && !loading && !empty && (
        <div className="ui-as-brief__panel" key="brief">
          {product.name && (
            <div className="ui-as-brief__product">
              <span className="ui-as-brief__thumb">
                <Icon icon={TShirtIcon} size={18} />
              </span>
              <span className="ui-as-brief__pinfo">
                <b title={product.name}>{product.name}</b>
                {/* Price and sales only when they are real numbers */}
                <span>
                  {[
                    Number.isFinite(product.price) && money(product.price),
                    Number.isFinite(product.sold) && `${num.format(product.sold)} sold this month`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              {product.tag && <span className="ui-as-brief__chip">{product.tag}</span>}
            </div>
          )}

          {angles.length > 0 && (
            <section className="ui-as-brief__section">
              <span className="ui-as-brief__label" id="ui-as-brief-angle">
                Selling angle
              </span>
              <div
                className="ui-as-brief__card"
                role="radiogroup"
                aria-labelledby="ui-as-brief-angle"
                onKeyDown={(e) => rove(e, angles.map((a) => a.label), angle, setAngle)}
              >
                {angles.map((a, i) => (
                  <button
                    key={i}
                    type="button"
                    role="radio"
                    aria-checked={angle === a.label}
                    tabIndex={angle === a.label || !angles.some((x) => x.label === angle) ? 0 : -1}
                    className="ui-as-brief__option"
                    onClick={() => setAngle(a.label)}
                  >
                    <span className="ui-as-brief__radio" aria-hidden="true" />
                    <span className="ui-as-brief__name">
                      <span title={a.label}>{a.label}</span>
                      {a.note && <small title={a.note}>{a.note}</small>}
                    </span>
                    <Signal value={a.signal} />
                  </button>
                ))}
              </div>
            </section>
          )}

          {audience.length > 0 && (
            <section className="ui-as-brief__section">
              <span className="ui-as-brief__label">Audience</span>
              <div className="ui-as-brief__card">
                <div className="ui-as-brief__pills">
                  {audience.map((a, i) => (
                    <span key={i} title={a}>
                      {a}
                    </span>
                  ))}
                </div>
              </div>
            </section>
          )}

          {channels.length > 0 && (
            <section className="ui-as-brief__section">
              <span className="ui-as-brief__label">Channels</span>
              <div className="ui-as-brief__card">
                {channels.map((c, i) => (
                  <div key={i} className="ui-as-brief__channel">
                    <Icon icon={c.icon} size={16} />
                    <Switch
                      className="ui-as-brief__toggle"
                      placement="end"
                      size="sm"
                      label={
                        <span className="ui-as-brief__name">
                          <span title={c.label}>{c.label}</span>
                          {c.note && <small title={c.note}>{c.note}</small>}
                        </span>
                      }
                      checked={active.has(c.label)}
                      onChange={() => toggle(c.label)}
                    />
                  </div>
                ))}
              </div>
            </section>
          )}

          {(palette.length > 0 || formats.length > 0) && (
            <section className="ui-as-brief__section ui-as-brief__card ui-as-brief__section--split">
              {palette.length > 0 && (
                <div>
                  <span className="ui-as-brief__label">Palette</span>
                  <div className="ui-as-brief__swatches">
                    {palette.map((c, i) => (
                      <span key={i}>
                        <i style={{ background: c.hex }} />
                        {c.name}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {formats.length > 0 && (
                <div>
                  <span className="ui-as-brief__label">Formats</span>
                  <div className="ui-as-brief__formats">
                    {formats.map((f, i) => {
                      // Wide formats get the full width, tall ones the full height
                      const [w, h] = f.ratio.split("/").map(Number);
                      return (
                        <span key={i}>
                          <i style={{ aspectRatio: f.ratio, ...(w > h && { width: 36, height: "auto" }) }} />
                          {f.label}
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          )}

          {details.length > 0 && (
            <section className="ui-as-brief__section">
              <span className="ui-as-brief__label">Details</span>
              <div className="ui-as-brief__card">
                <dl className="ui-as-brief__details">
                  {details.map((d, i) => (
                    <div key={i}>
                      <dt>
                        <Icon icon={d.icon} size={14} />
                        {d.label}
                      </dt>
                      <dd>{d.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </section>
          )}

          {briefFiles.length > 0 && (
            <section className="ui-as-brief__section">
              <span className="ui-as-brief__label">Files</span>
              <ArtifactChips
                names={briefFiles}
                onOpen={(name) => {
                  ws.open(name, briefTitle || "Brief");
                }}
              />
            </section>
          )}

          {!product.name && [angles, audience, channels, palette, formats, details].every((list) => list.length === 0) && (
            <p className="ui-as-brief__none">Nothing in this brief yet.</p>
          )}

          <div className="ui-as-brief__go">
            <span className="ui-as-brief__tags">
              {ads.length > 0 && <span>{count(ads.length, "ad", "ads")}</span>}
              <span>~2 min</span>
            </span>
            <Button size="sm" onClick={generate} disabled={generated === "busy"}>
              {generated === "busy" ? "Generating…" : generated === "yes" ? "Generate again" : "Generate ads"}
            </Button>
          </div>
        </div>
      )}

      {section === "Assets" && loading && (
        <Loading label="Loading assets" className="ui-as-brief__panel ui-as-brief__assets ui-acs-brief" key="assets-skel">
          <div className="ui-as-empty" data-bare="" data-skel="">
            <span className="ui-as-empty__icon">
              <Skeleton width={18} height={18} radius={4} />
            </span>
            <b className="ui-as-empty__title">
              <Line width={96} />
            </b>
            <p className="ui-as-empty__text">
              <Line width={212} />
              <Line width={132} />
            </p>
          </div>
        </Loading>
      )}

      {section === "Assets" && !loading && !empty && (
        <div className="ui-as-brief__panel ui-as-brief__assets" key="assets">
          {generated === "yes" && ads.length > 0 ? (
            <>
              <span className="ui-as-brief__label" title={angle}>
                {[count(ads.length, "ad", "ads"), angle].filter(Boolean).join(" · ")}
              </span>
              <div className="ui-as-ads">
                {ads.map((ad, i) => (
                  <figure key={i} className="ui-as-ad ui-as-rise" style={{ "--i": i, "--ad": ad.bg, "--ad-ink": ad.ink } as CSSProperties}>
                    <span className="ui-as-ad__art" style={{ aspectRatio: ad.ratio }}>
                      <Icon icon={TShirtIcon} size={22} />
                      <b title={ad.title}>{ad.title}</b>
                    </span>
                    <figcaption>
                      <b title={ad.format}>{ad.format}</b>
                      <span title={ad.channel}>{ad.channel}</span>
                    </figcaption>
                  </figure>
                ))}
              </div>
            </>
          ) : (
            <EmptyState
              bare
              icon={Image01Icon}
              title={generated === "busy" ? "Generating your ads…" : generated === "yes" ? "No ads came back" : "No assets yet"}
              text={
                generated === "busy"
                  ? "The creative pipeline is on it – this takes a moment."
                  : generated === "yes"
                    ? "The pipeline returned nothing – try another angle."
                    : "Fill in the brief and generate ads – they show up here."
              }
              action={
                generated === "no" ? (
                  <Button size="sm" variant="secondary" onClick={generate}>
                    Generate ads
                  </Button>
                ) : undefined
              }
            />
          )}
        </div>
      )}

      {section === "Activity" && loading && (
        <Loading label="Loading activity" className="ui-as-brief__panel ui-acs-brief" key="activity-skel">
          <ol className="ui-as-activity">
            {skel.activity.map(([a, b], i) => (
              <li key={i} data-skel="">
                <Skeleton width={27} height={27} radius="50%" />
                <span className="ui-as-activity__text">
                  <Line width={a} />
                  <Line width={b} bar={8} />
                </span>
              </li>
            ))}
          </ol>
        </Loading>
      )}

      {section === "Activity" && !loading && !empty && (
        <ol className="ui-as-brief__panel ui-as-activity" key="activity">
          {[
            ...(generated === "yes" ? [{ icon: SparklesIcon, text: [`${count(ads.length, "ad", "ads")} generated`, angle].filter(Boolean).join(" · "), time: "Just now" }] : []),
            ...(angle ? [{ icon: CheckmarkCircle02Icon, text: `Angle set to ${angle}`, time: "2 min ago" }] : []),
            { icon: Target02Icon, text: "Brand research checked the palette", time: "3 min ago" },
            ...(product.name ? [{ icon: ShoppingBag01Icon, text: `${product.name} picked as bestseller`, time: "4 min ago" }] : []),
            { icon: Megaphone01Icon, text: "Shopify import started", time: "6 min ago" },
            { icon: CheckListIcon, text: briefTitle ? `Brief “${briefTitle}” created` : "Brief created", time: "7 min ago" },
          ].map((item, i) => (
            <li key={i} className="ui-as-rise" style={{ "--i": i } as CSSProperties}>
              <span className="ui-as-activity__icon">
                <Icon icon={item.icon} size={14} />
              </span>
              <span className="ui-as-activity__text">
                {item.text}
                <small>{item.time}</small>
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );

  // The work area's tabs: the brief first, then the files you open from it – and New tabs with the + after them
  const ws = useWorkArea({
    // While loading the tab goes by "Brief" – the brief's own name comes with the data
    tabs: [{ id: "brief", title: (!loading && !empty && briefTitle) || "Brief", icon: CheckListIcon, content: brief }],
    artifacts: empty ? noArtifacts : briefArtifacts,
    newTab: { sources: loading || empty ? [] : briefSources },
  });

  return (
    // The brief lives in the App Shell's work area on the right – resizable, and it folds away like the Workspace
    <AppShell
      active={empty ? undefined : chatTitle}
      chats={empty ? [] : sidebarChats}
      workArea={ws}
      panelTitle="Brief"
      panelWidth={{ default: 380, min: 320, max: 520 }}
      {...props}
    >
      <style href="ui-screen-agent-chat" precedence="default">
        {css}
      </style>
      <div className="ui-as-chat">
        <section className="ui-as-chat__main">
          <header className="ui-as-chat__bar">
            <span className="ui-as-chat__crumbs">
              {/* Back to the start of a chat – the sidebar's "New chat" pen marks it */}
              <button type="button" className="ui-as-chat__home" onClick={() => props.onNavigate?.("New chat")}>
                <Icon icon={PencilEdit02Icon} size={15} />
                Home
              </button>
              {loading ? (
                <>
                  <i>/</i> <Skeleton width={148} height={10} />
                </>
              ) : !empty && chatTitle && (
                <>
                  <i>/</i> <b title={chatTitle}>{chatTitle}</b>
                </>
              )}
              {!empty && (
              <Dropdown
                items={[
                  { label: pinned ? "Unpin chat" : "Pin chat", icon: PinIcon, onSelect: () => setPinned((p) => !p) },
                  { label: "Rename", icon: PencilEdit02Icon },
                  { label: "Share", icon: Share08Icon },
                  { label: "Delete chat", icon: Delete02Icon, danger: true },
                ]}
                trigger={({ open, toggle }) => (
                  <button type="button" className="ui-as-icon-btn" aria-label="Chat options" aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
                    <Icon icon={MoreHorizontalIcon} size={15} />
                  </button>
                )}
              />
              )}
            </span>
          </header>

          <div ref={thread} className="ui-as-chat__thread">
            {loading ? (
              <Loading label="Loading chat" className="ui-as-chat__column">
                <p className="ui-as-chat__user" data-skel="">
                  <Line width={88} />
                </p>
                <div className="ui-as-chat__answer" data-skel="">
                  <p className="ui-acs-p">
                    <Line width={skel.answer[0][0]} />
                  </p>
                  <span className="ui-as-chat__worked">
                    <Skeleton width={15} height={15} radius={3} />
                    <Skeleton width={112} height={8} />
                  </span>
                  {skel.answer.slice(1).map((lines, i) => (
                    <p key={i} className="ui-acs-p">
                      {lines.map((w, j) => (
                        <Line key={j} width={w} />
                      ))}
                    </p>
                  ))}
                  <span className="ui-as-chat__label">
                    <Line width={92} bar={8} />
                  </span>
                  <div className="ui-as-chat__agents">
                    {skel.agents.map((w, i) => (
                      <span key={i} className="ui-as-chat__agent">
                        <Skeleton width={14} height={14} radius={4} />
                        <Skeleton width={w} height={10} />
                      </span>
                    ))}
                  </div>
                </div>
              </Loading>
            ) : empty ? (
              <div className="ui-as-center">
                <EmptyState
                  bare
                  icon={BubbleChatAddIcon}
                  title="No chats yet"
                  text="Start a chat with the orchestrator – it writes the brief and lines up the agents for you."
                  action={
                    <Button variant="secondary" size="sm" icon={<Icon icon={PencilEdit02Icon} size={15} />} onClick={() => props.onNavigate?.("New chat")}>
                      Start a chat
                    </Button>
                  }
                />
              </div>
            ) : (
            <div className="ui-as-chat__column">
              <p className="ui-as-chat__user">Desire-driven</p>

              <div className="ui-as-chat__answer">
                <p>I&apos;ll pull your bestseller first, then line up the creative generation.</p>
                {/* The finished thinking, folded away – the same header as the Thinking State in the answers below */}
                <span className="ui-as-chat__worked">
                  <span className="ui-as-chat__mark" aria-hidden="true">
                    {Array.from({ length: 9 }, (_, i) => (
                      <i key={i} />
                    ))}
                  </span>
                  Worked for 3m 38s
                </span>
                <p>
                  Your bestseller is the Linen Overshirt (the only product synced so far – Shopify is still importing, so
                  treat that ranking as provisional).
                </p>
                <p>
                  Before I brief and generate the ads, I need one thing I can&apos;t infer, because it drives the whole copy
                  structure: how should we sell this shirt?
                </p>

                {agents.length > 0 && (
                  <>
                    <span className="ui-as-chat__label">Agents working</span>
                    <div className="ui-as-chat__agents">
                      {agents.map((a, i) => (
                        <span key={i} className="ui-as-chat__agent" data-active={i === 0 || undefined}>
                          <Icon icon={a.icon} size={14} />
                          <span title={a.label}>{a.label}</span>
                        </span>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <ChatMessages messages={chat.messages} scroller={thread} onDone={chat.finish} />
            </div>
            )}
          </div>

          <div className="ui-as-chat__composer">
            <span className="ui-as-chat__route">
              <span className="ui-as-chat__avatar">
                <Icon icon={AiBrain01Icon} size={12} />
              </span>
              <b>Orchestrator</b> Routes each request
            </span>
            {/* The library's Chat Composer (clean); while an answer is still being written, a new message waits its turn */}
            <ChatComposer placeholder="Ask anything or @ to add context" onSend={(text) => !loading && !empty && !chat.busy && chat.send(text)} tray={false} />
          </div>
        </section>
      </div>
    </AppShell>
  );
}



/** A section of the brief while it loads: its label stays, the card under it is gray */
function BriefSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="ui-as-brief__section">
      <span className="ui-as-brief__label">{label}</span>
      {children}
    </section>
  );
}

/** Three bars for how strong an angle's signal is; values outside 0–3 are clamped */
function Signal({ value }: { value: number }) {
  const level = Math.min(3, Math.max(0, Math.round(value) || 0));
  return (
    <span className="ui-as-brief__signal" aria-label={`Signal ${level} of 3`}>
      {[1, 2, 3].map((n) => (
        <i key={n} data-on={n <= level || undefined} />
      ))}
    </span>
  );
}

/* ---------- Styles ---------- */

const css = /* css */ `
/* Agent chat: thread and composer in the page, the brief in the App Shell's work area on the right */
.ui-as-chat { display: flex; height: 100%; min-height: 0; }
.ui-as-chat__main { display: flex; flex: 1; flex-direction: column; min-width: 0; }

.ui-as-chat__bar {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: space-between;
  height: var(--as-head-h, 48px);
  padding: 0 12px 0 20px;
  color: var(--muted);
}
.ui-as-chat__crumbs { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; }
.ui-as-chat__crumbs i { font-style: normal; color: var(--faint); }
.ui-as-chat__home { display: inline-flex; align-items: center; gap: 8px; color: inherit; transition: color 140ms ease; }
.ui-as-chat__home:hover { color: var(--ink); }
.ui-as-chat__crumbs > * { flex: none; }
/* Long chat and brief names stay on one line */
.ui-as-chat__crumbs > b { flex: 0 1 auto; min-width: 0; overflow: hidden; font-weight: 500; white-space: nowrap; text-overflow: ellipsis; color: var(--ink); }
.ui-as-chat__bar { gap: 12px; }
.ui-as-chat__bar > .ui-as-icon-btn { flex: none; }
.ui-as-chat__crumbs .ui-as-icon-btn { width: 24px; height: 24px; margin-left: -2px; }
/* While the brief is folded away, its icon sits in the bar's right end – the shell puts it on the bar's centerline */
.ui-as-app:has(.ui-as-chat) > .ui-as-panel-open { right: calc(var(--frame-gap) + 12px); }

.ui-as-chat__thread { flex: 1; min-height: 0; overflow-y: auto; padding: 40px 32px 16px; }
.ui-as-chat__column { display: flex; flex-direction: column; gap: 22px; max-width: 680px; margin: 0 auto; }
.ui-as-chat__user {
  align-self: flex-end;
  max-width: 80%;
  overflow-wrap: anywhere;
  margin: 0;
  padding: 8px 14px;
  border-radius: calc(var(--aui-radius-lg, 10px) + 2px);
  background: var(--chip);
  font-size: 14px;
  color: var(--ink);
}
.ui-as-chat__answer {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 14px;
  font-size: 14px;
  line-height: 1.6;
  color: var(--ink);
}
.ui-as-chat__answer p { margin: 0; }
.ui-as-chat__route { display: flex; align-items: center; gap: 8px; font-weight: 500; }
.ui-as-chat__avatar {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--chip);
  color: var(--ink);
}
/* The finished thinking, folded: the Thinking State's header – pixel mark and "Worked for …" */
.ui-as-chat__worked { display: flex; align-items: center; gap: 10px; height: 33px; margin: -4px 0; font-size: 12px; font-weight: 500; color: var(--ink); }
.ui-as-chat__mark { display: grid; grid-template-columns: repeat(3, 3px); grid-auto-rows: 3px; gap: 1.5px; place-content: center; width: 15px; height: 15px; }
.ui-as-chat__mark i { border-radius: 0.75px; background: rgba(0, 96, 226, 0.765); }
.ui-as-chat__label { padding-top: 4px; font-size: 12.5px; color: var(--muted); }
.ui-as-chat__agents { display: flex; flex-wrap: wrap; gap: 6px; max-width: 100%; margin-top: -6px; }
.ui-as-chat__agent {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 12px 0 10px;
  border-radius: 999px;
  box-shadow: inset 0 0 0 0.5px var(--line-strong);
  max-width: 100%;
  font-size: 13px;
  color: var(--text);
}
.ui-as-chat__agent svg { flex: none; color: var(--muted); }
.ui-as-chat__agent span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ui-as-chat__agent[data-active] { background: var(--chip); box-shadow: none; color: var(--ink); }
.ui-as-chat__agent[data-active] svg { color: var(--ink); }

.ui-as-chat__composer { display: flex; flex-direction: column; gap: 8px; width: 100%; max-width: 744px; margin: 0 auto; padding: 8px 32px 24px; }
.ui-as-chat__route { font-size: 13px; font-weight: 400; color: var(--muted); }
.ui-as-chat__composer > .ui-ccc { max-width: none; }
.ui-as-chat__route b { font-weight: 500; color: var(--ink); }

/* The brief, laid out like the Workspace pane: small labels over cards with hairlines */
.ui-as-brief { display: flex; flex-direction: column; gap: 18px; min-height: 100%; padding: 0 2px; }
.ui-as-brief__seg { display: flex; flex: none; gap: 2px; padding: 3px; border-radius: calc(var(--aui-radius, 7px) + 3px); background: var(--chip); }
.ui-as-brief__seg button {
  flex: 1;
  height: 26px;
  border-radius: var(--aui-radius, 7px);
  font-size: 13px;
  font-weight: 500;
  color: var(--muted);
  transition: background-color 140ms ease, color 140ms ease;
}
.ui-as-brief__seg button:hover { color: var(--ink); }
.ui-as-brief__seg button[aria-selected="true"] { background: var(--card); box-shadow: var(--card-shadow); color: var(--ink); }

/* One white card, like the Workspace's lists */
.ui-as-brief__card,
.ui-as-brief__product,
.ui-as-brief__go,
.ui-as-activity {
  border-radius: calc(var(--aui-radius-lg, 10px) + 2px);
  background: var(--card);
  box-shadow: inset 0 0 0 0.5px var(--line-strong), var(--shadow);
}
.ui-as-brief__card { display: flex; flex-direction: column; padding: 4px 12px; }
.ui-as-brief__card:has(> .ui-as-brief__pills),
.ui-as-brief__card:has(> .ui-as-brief__details) { padding: 12px; }

.ui-as-brief__product { display: flex; align-items: center; gap: 12px; padding: 10px 12px; }
.ui-as-brief__thumb {
  display: grid;
  flex: none;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 10px;
  background: #efeada;
  color: var(--aui-warning, #b25e00);
}
.ui-as-brief__pinfo { display: flex; flex: 1; flex-direction: column; min-width: 0; font-size: 12px; line-height: 17px; color: var(--muted); }
.ui-as-brief__pinfo b { font-size: 13px; font-weight: 500; line-height: 20px; color: var(--strong); }
.ui-as-brief__pinfo > b { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
/* Price and sales are numbers – they wrap to a second line instead of being cut */
.ui-as-brief__pinfo > span { overflow-wrap: anywhere; }
.ui-as-brief__chip { flex: none; max-width: 40%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; padding: 2px 8px; border-radius: 999px; background: color-mix(in srgb, var(--aui-green, #5fc88a) 10%, transparent); font-size: 12px; font-weight: 500; color: var(--aui-success, #1e8a4f); }

.ui-as-brief__section { display: flex; flex-direction: column; gap: 8px; }
.ui-as-brief__section--split { flex-direction: row; flex-wrap: wrap; justify-content: space-between; gap: 16px; padding: 12px; }
.ui-as-brief__none { margin: 8px 4px; font-size: 13px; color: var(--muted); }
.ui-as-brief__label { padding: 0 4px; font-size: 12px; font-weight: 500; line-height: 16px; color: var(--muted); }
.ui-as-brief__section--split .ui-as-brief__label { display: block; padding: 0 0 10px; }

.ui-as-brief__option {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 46px;
  margin: 0 -8px;
  padding: 0 8px;
  border-radius: calc(var(--aui-radius-sm, 5px) + 5px);
  color: var(--muted);
  text-align: left;
  transition: background-color 140ms ease, color 140ms ease, box-shadow 140ms ease;
}
.ui-as-brief__option:hover { background: var(--hover); color: var(--ink); }
.ui-as-brief__option[aria-checked="true"] { background: var(--chip); color: var(--ink); }
.ui-as-brief__radio { flex: none; width: 14px; height: 14px; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--line-strong); transition: box-shadow 160ms ease; }
.ui-as-brief__option[aria-checked="true"] .ui-as-brief__radio { box-shadow: inset 0 0 0 4px var(--ink); }
.ui-as-brief__name { display: flex; flex: 1; flex-direction: column; min-width: 0; font-size: 13px; font-weight: 500; line-height: 18px; color: var(--ink); }
.ui-as-brief__option .ui-as-brief__name { color: inherit; }
.ui-as-brief__name > * { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ui-as-brief__name small { font-size: 12.5px; font-weight: 400; line-height: 17px; color: var(--faint); }
.ui-as-brief__signal { display: flex; flex: none; align-items: flex-end; gap: 2px; height: 11px; }
.ui-as-brief__signal i { width: 3px; border-radius: 1px; background: #d9d9d9; }
.ui-as-brief__signal i:nth-child(1) { height: 5px; }
.ui-as-brief__signal i:nth-child(2) { height: 8px; }
.ui-as-brief__signal i:nth-child(3) { height: 11px; }
.ui-as-brief__signal i[data-on] { background: var(--aui-success, #1e8a4f); }

.ui-as-brief__pills { display: flex; flex-wrap: wrap; gap: 8px; }
.ui-as-brief__pills span { max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; padding: 4px 10px; border-radius: 999px; box-shadow: inset 0 0 0 0.5px var(--line-strong); font-size: 12.5px; color: var(--text); }

.ui-as-brief__channel { display: flex; align-items: center; gap: 12px; min-height: 44px; }
/* The name and its switch: the library's Switch, across the rest of the row */
.ui-as-brief__toggle { flex: 1; min-width: 0; }
.ui-as-brief__channel > svg { flex: none; color: var(--muted); }
/* Small switch, drawn on the checkbox itself */

.ui-as-brief__swatches, .ui-as-brief__formats { display: flex; flex-wrap: wrap; gap: 10px 14px; white-space: nowrap; font-size: 12px; line-height: 16px; color: var(--muted); }
.ui-as-brief__swatches span, .ui-as-brief__formats span { display: flex; flex-direction: column; align-items: center; gap: 6px; }
/* A long color or format name wraps under its swatch instead of running out of the card */
.ui-as-brief__swatches span, .ui-as-brief__formats span { max-width: 100%; white-space: normal; text-align: center; overflow-wrap: anywhere; }
.ui-as-brief__swatches i { flex: none; width: 22px; height: 22px; border-radius: 50%; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.08); }
.ui-as-brief__formats span { justify-content: flex-end; min-height: 44px; }
.ui-as-brief__formats i { height: 24px; max-width: 36px; border: 1.5px solid var(--faint); border-radius: 4px; }

.ui-as-brief__details { display: grid; gap: 12px; margin: 0; }
.ui-as-brief__details div { display: flex; align-items: center; justify-content: space-between; font-size: 13px; }
.ui-as-brief__details div { gap: 16px; }
.ui-as-brief__details dt { display: flex; flex: none; align-items: center; gap: 8px; color: var(--muted); }
.ui-as-brief__details dd { min-width: 0; margin: 0; text-align: right; overflow-wrap: anywhere; font-weight: 500; color: var(--ink); font-variant-numeric: tabular-nums; }

.ui-as-brief__panel { display: flex; flex: 1 0 auto; flex-direction: column; gap: 18px; animation: ui-as-rise 380ms var(--ease) both; }
/* An empty section: its empty state sits in the middle of the panel */
.ui-as-brief__panel:has(> .ui-as-empty[data-bare]) { justify-content: center; padding-bottom: 48px; }
.ui-as-ads { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.ui-as-ad { margin: 0; }
.ui-as-ad__art {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 12px;
  border-radius: 12px;
  background: var(--ad);
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.06);
  color: var(--ad-ink);
}
/* Long headlines break where they must and stop after four lines */
.ui-as-ad__art b {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
  font-size: 15px;
  font-weight: 500;
  line-height: 1.2;
  letter-spacing: -0.01em;
  overflow-wrap: anywhere;
}
.ui-as-ad figcaption { display: flex; justify-content: space-between; gap: 8px; margin-top: 6px; font-size: 12.5px; font-weight: 500; color: var(--ink); }
.ui-as-ad figcaption > * { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ui-as-ad figcaption b { flex: none; max-width: 60%; font-weight: 500; }
.ui-as-ad figcaption span { font-weight: 400; color: var(--muted); }
.ui-as-brief__assets > .ui-as-brief__label { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.ui-as-activity { flex: none !important; margin: 0; padding: 14px 12px 0; list-style: none; }
.ui-as-activity li { position: relative; display: flex; gap: 12px; padding-bottom: 18px; }
/* A fine line joins the icons into a timeline */
.ui-as-activity li:not(:last-child)::before { content: ""; position: absolute; top: 28px; bottom: 2px; left: 13px; width: 1px; background: var(--line); }
.ui-as-activity__icon { display: grid; flex: none; place-items: center; width: 27px; height: 27px; border-radius: 50%; box-shadow: inset 0 0 0 0.5px var(--line-strong); color: var(--muted); }
.ui-as-activity__text { display: flex; flex-direction: column; min-width: 0; padding-top: 3px; overflow-wrap: anywhere; font-size: 13px; line-height: 19px; color: var(--ink); }
.ui-as-activity__text small { font-size: 12.5px; color: var(--faint); }

.ui-as-brief__go {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: auto;
  padding: 10px 10px 10px 12px;
  /* Stays in view at the bottom when the brief is taller than the work area */
  position: sticky;
  bottom: 0;
  z-index: 1;
}
/* A ring in the work area's white around it, so nothing shows past its rounded corners */
.ui-as-brief__go { box-shadow: inset 0 0 0 0.5px var(--line-strong), var(--shadow), 0 0 0 12px var(--card); }
/* Content scrolling under it fades out just above the bar; below it the white ring covers – a shadow, so it adds no
   scroll room and the bar doesn't creep up at the very end */
.ui-as-brief__go::before {
  content: "";
  position: absolute;
  left: -8px;
  right: -8px;
  pointer-events: none;
}
.ui-as-brief__go::before { bottom: calc(100% + 0.5px); height: 28px; background: linear-gradient(to bottom, transparent, var(--card) 85%); }
/* Scrolled to the end, the last card sits clear of the fade */
.ui-as-brief__panel > :nth-last-child(2) { margin-bottom: 12px; }
.ui-as-brief__tags { display: flex; gap: 4px; }
.ui-as-brief__tags span { padding: 3px 9px; border-radius: 999px; box-shadow: inset 0 0 0 0.5px var(--line-strong); font-size: 12.5px; font-weight: 500; color: var(--text); }

/* Loading: gray bars in the real rows and cards; each bar sits in the middle of its line, the line keeps its height */
.ui-as-chat [data-skel], .ui-acs-brief [data-skel] { pointer-events: none; }
.ui-acs-line { display: flex; align-items: center; height: 1lh; font-style: normal; }
.ui-as-chat__answer > .ui-acs-p { display: flex; flex-direction: column; align-self: stretch; }
.ui-as-chat__answer .ui-as-chat__label { display: flex; }
/* The pills, swatches, formats and tags style every span in them – not the gray bars */
.ui-acs-brief :is(.ui-as-brief__pills, .ui-as-brief__swatches, .ui-as-brief__formats, .ui-as-brief__tags) .ui-as-skel { min-height: 0; padding: 0; box-shadow: none; }
/* The brief's files: chips in the shape of the App Shell's file chips */
.ui-acs-files { display: flex; flex-wrap: wrap; gap: 6px; }
.ui-acs-file { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 9px 0 7px; border-radius: calc(var(--aui-radius-sm, 5px) + 1px); background: var(--chip); }
.ui-acs-brief .ui-as-empty__text { display: flex; flex-direction: column; align-items: center; }

:where(.dark, [data-theme="dark"]) .ui-as-brief__thumb { background: #3a3329; color: #d9cda5; }
:where(.dark, [data-theme="dark"]) .ui-as-brief__signal i:not([data-on]) { background: #3a3a3f; }

/* Room for the sidebar icon on narrow screens, where the sidebar is a drawer */
.ui-as-chat__main > .ui-as-chat__bar { transition: padding 420ms var(--ease); }
/* While the brief is folded away its icon waits at the bar's right end – a long chat name stops before it */
.ui-as-app[data-panel="closed"] .ui-as-chat__main > .ui-as-chat__bar { padding-right: 52px; }
@container ui-as (max-width: 900px) {
  /* …and for the brief's icon on the right, so the chat's ⋯ never sits under it */
  .ui-as-chat__main > .ui-as-chat__bar { padding-left: 52px; padding-right: 52px; }
}
@container ui-as (max-width: 600px) {
  /* Only the chat's name stays in the bar */
  .ui-as-chat__main .ui-as-chat__crumbs { min-width: 0; }
  .ui-as-chat__main .ui-as-chat__crumbs > :is(svg, i, .ui-as-chat__home) { display: none; }
  .ui-as-chat__main .ui-as-chat__crumbs { font-size: 0; }
  .ui-as-chat__main .ui-as-chat__crumbs > b { overflow: hidden; font-size: 13px; white-space: nowrap; text-overflow: ellipsis; }
  .ui-as-chat__thread { padding: 24px 16px 12px; }
  .ui-as-chat__composer { padding: 6px 8px 8px; }
  .ui-as-chat__route { padding-left: 6px; }
}
`;
