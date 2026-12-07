// Small view helpers in Herdr's own style (the shipped confirm, spaces and
// machine-add mods): theme colors only, 6 px state dots, 8 px radii.
import { div } from "gpui-kit";
import { Button, Checkbox, Input, h_flex, v_flex } from "gpui-base";

export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** kind: "primary" | "secondary" | "danger" | "ghost". */
export function button(t, id, label, onClick, { kind = "secondary", disabled = false, tooltip = null, a11y = null } = {}) {
  const bg = { primary: t.solid, danger: t.blocked, secondary: t.raised, ghost: "#00000000" }[kind];
  const fg = { primary: t.solid_foreground, danger: t.solid_foreground, secondary: t.foreground, ghost: t.muted }[kind];
  let b = Button.new(id).h(26).px(10).flex_none().items_center().justify_center().rounded(6).text_size(12)
    .border_1().border_color(kind === "secondary" ? t.input : kind === "ghost" ? "#00000000" : bg).bg(bg).text_color(fg)
    .accessibility_label(a11y ?? label).disabled(disabled).child(label);
  if (disabled) b = b.opacity(0.45);
  else b = b.cursor_pointer().hover(s => (kind === "ghost" ? s.bg(t.hover).text_color(t.foreground) : s.opacity(0.88))).on_click(onClick);
  if (tooltip) b = b.tooltip(tooltip);
  return b;
}

export const dot = (color, { pulse = false } = {}) => {
  let d = div().size(6).rounded(3).flex_none().bg(color);
  return pulse ? d.loop("opacity", { from: 0.35, to: 1, period: 1100 }) : d;
};

/** A quiet label: dot + text, as the Spaces sidebar shows machine state. */
export const badge = (t, id, color, text, { pulse = false, tooltip = null } = {}) => {
  let b = h_flex().id(id).flex_none().items_center().gap(5).px(6).h(20).rounded(5).bg(t.raised).text_size(11).text_color(t.muted)
    .child(dot(color, { pulse })).child(text);
  return tooltip ? b.tooltip(tooltip) : b;
};

export function chip(t, id, label, selected, onClick, { position, size } = {}) {
  let c = Button.new(id).h(24).px(9).flex_none().items_center().rounded(12).text_size(12)
    .border_1().border_color(selected ? t.accent : t.border).bg(selected ? t.selected ?? t.raised : "#00000000")
    .text_color(selected ? t.foreground : t.muted).cursor_pointer().selected(selected).accessibility_label(label)
    .hover(s => s.bg(t.hover)).on_click(onClick).child(label);
  return position ? c.set_position(position, size) : c;
}

export const spinner = t => div().flex_none().text_color(t.muted).child(SPINNER[0]).frames(SPINNER, 90);

// ---- 0.3.0: sections, forms and cards -------------------------------------------------------


/** Section tabs in the header: role tab_list / tab, selected state announced. */
export function tabs(t, id, items, current, onSelect) {
  return h_flex().id(id).gap(2).items_center().flex_wrap().role("tab_list").children(items.map((it, i) => div().id(`${id}-${it.id}-tab`).role("tab").aria_selected(current === it.id).child(
    Button.new(`${id}-${it.id}`).h(26).px(10).flex_none().items_center().rounded(6).text_size(12)
      .accessibility_label(it.count ? `${it.a11y ?? it.label}, ${it.count}` : it.a11y ?? it.label)
      .bg(current === it.id ? t.selected ?? t.raised : "#00000000").text_color(current === it.id ? t.foreground : t.muted)
      .when(current === it.id, el => el.font_semibold())
      .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => onSelect(it.id, cx))
      .child(it.count ? `${it.label} · ${it.count}` : it.label))));
}

/** A checkbox with its label (drawn here: gpui-kit's Checkbox has no styling). */
export function checkbox(t, id, checked, onClick, label = null, { disabled = false, a11y = null } = {}) {
  const box = div().size(14).flex_none().rounded(3).border_1().border_color(checked ? t.accent : t.input).bg(checked ? t.accent : t.background)
    .items_center().justify_center().text_size(10).text_color(t.accent_foreground ?? t.solid_foreground).child(checked ? "✓" : "");
  let c = Checkbox.new(id).checked(checked).flex_none().h_flex().items_center().gap(6).text_size(12).accessibility_label(a11y ?? label ?? id)
    .child(box).children(label ? [div().text_color(disabled ? t.dim : t.foreground).child(label)] : []);
  if (disabled) return c.opacity(0.5);
  // A Checkbox is a controlled toggle: it reports through on_change (on_click never fires on it).
  return c.cursor_pointer().on_change((on, cx) => { cx.stop_propagation(); onClick(on, cx); });
}

/** A labelled form field: label, control, optional hint and error. */
export function field(t, id, label, control, { hint = null, error = null, width = 150 } = {}) {
  return h_flex().id(id).items_start().gap(10).min_w(0)
    .child(div().w(width).flex_none().pt(5).text_size(12).text_color(t.muted).child(label))
    .child(v_flex().flex_1().min_w(0).gap(3).child(control)
      .children([hint ? div().text_size(11).text_color(t.dim).child(hint) : null, error ? div().text_size(11).text_color(t.blocked).role("alert").child(error) : null].filter(Boolean)));
}

/** A text input drawn in the panel's style. state: an InputState made in init or a handler. */
export function textInput(t, state, { width = null, a11y = "Text", mono = false } = {}) {
  let i = Input.new(state).h(26).px(8).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12).accessibility_label(a11y);
  if (mono) i = i.font_family("monospace");
  return width ? i.w(width) : i.w_full();
}

/** A titled card. */
export function card(t, id, title, children, { subtitle = null, actions = [] } = {}) {
  return v_flex().id(id).gap(6).p(10).rounded(8).bg(t.raised).border_1().border_color(t.border)
    .child(h_flex().items_center().gap(8)
      .child(div().flex_1().min_w(0).font_semibold().text_size(12).child(title))
      .children(actions))
    .children([subtitle ? div().text_size(11).text_color(t.dim).child(subtitle) : null].filter(Boolean))
    .children(children);
}

/** "key: value" rows in details. */
export const kvRow = (t, k, v, { width = 150 } = {}) =>
  h_flex().gap(8).text_size(12).child(div().w(width).flex_none().text_color(t.dim).child(k)).child(div().flex_1().min_w(0).child(v ?? "—"));

/** A status line: dot + text, colored by level. */
export function statusLine(t, id, level, text) {
  const color = level === "error" ? t.blocked : level === "warning" ? t.working : level === "success" ? t.ansi2 : t.dim;
  return h_flex().id(id).items_start().gap(6).text_size(12).role(level === "error" ? "alert" : "status")
    .child(div().mt(5).child(dot(color))).child(div().flex_1().min_w(0).child(text));
}

/** Monospace snippet with a Copy button (commands the person may run themselves). */
export function command(t, id, text) {
  return h_flex().id(id).gap(6).items_center().min_w(0)
    .child(div().flex_1().min_w(0).px(6).py(2).rounded(4).bg(t.background).font_family("monospace").text_size(11).child(text))
    .child(button(t, `${id}-copy`, "Copy", (_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(text); }, { kind: "ghost", a11y: `Copy ${text}` }));
}
