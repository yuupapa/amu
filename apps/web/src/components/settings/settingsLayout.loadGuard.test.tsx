import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { describe, expect, it } from "vite-plus/test";

import { ServerSettingsGate, serverSettingsLoading } from "./settingsLayout";

describe("settings load guard", () => {
  it("is loading only while a connected environment has not sent its settings", () => {
    expect(serverSettingsLoading(null)).toBe(false);
    expect(serverSettingsLoading({ target: null, connectedEnvironments: [{}] })).toBe(true);
    expect(serverSettingsLoading({ target: {}, connectedEnvironments: [{}] })).toBe(false);
    // Nothing connected: nothing is on its way, so controls stay usable.
    expect(serverSettingsLoading({ target: null, connectedEnvironments: [] })).toBe(false);
  });

  it("shows the loading line and disables the controls until the settings arrive", () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(
        <ServerSettingsGate loading>
          <button type="button">toggle</button>
        </ServerSettingsGate>,
      );
    });
    expect(renderer.root.findByProps({ role: "status" }).children).toEqual(["Loading settings…"]);
    expect(renderer.root.findByType("fieldset").props.disabled).toBe(true);
    act(() => {
      renderer.update(
        <ServerSettingsGate loading={false}>
          <button type="button">toggle</button>
        </ServerSettingsGate>,
      );
    });
    expect(renderer.root.findAllByProps({ role: "status" })).toHaveLength(0);
    expect(renderer.root.findByType("fieldset").props.disabled).toBe(false);
  });
});
