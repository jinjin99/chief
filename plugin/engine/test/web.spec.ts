// 网页版面板（plugin/hosts/web）：画出来的树翻成 HTML、按钮回调按地址找回来、字都转义。
import { describe, expect, it } from "vitest";
import { markdown, render, type Handlers, type Node } from "../../hosts/web/tree";

const el = (type: string, props: Record<string, unknown>, ...children: Node[]): Node => ({ type, props, children });

describe("网页版面板的 HTML", () => {
  it("字都转义，链接只认 http(s)", () => {
    const html = render(el("Box", {}, el("Text", {}, "<script>alert(1)</script>")), new Map());
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(markdown("[点我](javascript:alert(1)) [好](https://github.com/acme/shop/pull/1)")).not.toContain('href="javascript');
    expect(markdown("[好](https://github.com/acme/shop/pull/1)")).toContain('href="https://github.com/acme/shop/pull/1"');
    expect(markdown("**粗** `x<y`")).toBe("<b>粗</b> <code>x&lt;y</code>");
  });

  it("按钮、输入框按 key 找回调；同名的加序号", async () => {
    const hits: string[] = [];
    const handlers: Handlers = new Map();
    const tree = el("Box", { flexDirection: "column", gap: "sm" },
      el("Button", { key: "send-1", onPress: () => hits.push("send") }, "发送"),
      el("Button", { onPress: () => hits.push("a") }, "撤回"),
      el("Button", { onPress: () => hits.push("b") }, "撤回"),
      el("Input", { key: "note", onSubmit: (v: string) => hits.push(`note:${v}`), placeholder: '说"点"' }),
    );
    const html = render(tree, handlers);
    expect([...handlers.keys()]).toEqual(["b:send-1", "b:撤回", "b:撤回#1", "i:note"]);
    expect(html).toContain('placeholder="说&quot;点&quot;"');
    expect(html).toContain("flex-direction:column;gap:8px");
    await handlers.get("b:撤回#1")!("");
    await handlers.get("i:note")!("好的");
    expect(hits).toEqual(["b", "note:好的"]);
  });

  it("样式值只认词和数，塞不进别的 CSS", () => {
    const html = render(el("Box", { borderStyle: "round", borderColor: "red;background:url(x)", width: "100%;x" }), new Map());
    expect(html).not.toContain("url(");
    expect(html).toContain("border:1px solid var(--c-inactive)");
  });
});

describe("别的应用里的面板文字", () => {
  it("不提 Claude 的斜杠命令和 Skill 工具；Claude 里照旧", async () => {
    const { DICTS, setLocale, t } = await import("../../hooks/i18n");
    for (const loc of ["zh", "en"] as const) {
      setLocale(loc);
      (globalThis as { chiefHost?: string }).chiefHost = "antigravity";
      const d = t();
      for (const s of [d.app.crashHint, d.app.reloadSkill, d.header.hubDownHelp, d.setup.keyMismatch, d.setup.listening, d.setup.useThis, d.setup.firstSteps, d.setup.updateFailed]) {
        expect(s).not.toMatch(/(^|[\s「（])\/chief\b|\/reload-plugins|Skill 工具|Monitor/);
      }
      expect(d.setup.title).toBe(DICTS[loc].setup.title);
      delete (globalThis as { chiefHost?: string }).chiefHost;
      expect(t().setup.listening).toBe(DICTS[loc].setup.listening);
    }
    setLocale("zh");
  });
});
