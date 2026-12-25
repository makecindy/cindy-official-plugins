'use strict';
// tvOS and visionOS expose a fixed framebuffer, not an iPhone orientation.
// Read the connected screen rather than guessing a resolution from the model.
function connectedScreens(output) {
  return String(output).split(/(?=^\s*Screen ID:)/m).filter(block => /^\s*Screen ID:/m.test(block)).map(block => {
    const id = block.match(/^\s*Screen ID:\s*(\d+)/m);
    const pixels = block.match(/^\s*Pixel Size:\s*\{(\d+),\s*(\d+)\}/m);
    const scale = block.match(/^\s*Preferred UI Scale:\s*([\d.]+)/m);
    const name = block.match(/^\s*Device Name:\s*(\S+)/m)?.[1];
    if (!id || !pixels || !scale || !name) return null;
    const width = Number(pixels[1]), height = Number(pixels[2]), density = Number(scale[1]);
    if (!(width > 0 && height > 0 && density > 0 && density <= 4)) return null;
    return {name, type: block.match(/^\s*Screen Type:\s*(\S+)/m)?.[1], turned: block.match(/^\s*UI Orientation:\s*(.+?)\s*$/m)?.[1],
      width: width / density, height: height / density, target: {screenId: Number(id[1]), litPanel: 'primary', pixelSize: {width, height}}};
  }).filter(Boolean);
}
function fixedScreen(output) {
  const screens = connectedScreens(output);
  const selected = screens.find(s => s.name === 'primary') || (screens.length === 1 ? screens[0] : null);
  if (!selected) throw Object.assign(new Error('No unambiguous connected simulator screen'), {code: 'SCREEN_UNAVAILABLE', execution: 'not_executed'});
  return {width: selected.width, height: selected.height, orientation: 'portrait', target: selected.target};
}
// iOS: the same properties Baguette's own screen check reads, in about 0.3 s and
// without Baguette. Measured against describe-ui on Xcode 27 in every orientation
// an iPhone takes.
const TURNED = {Portrait: 'portrait', 'Landscape Left': 'landscape-left', 'Landscape Right': 'landscape-right'};
/**
 * {panels, screen}: how many built-in panels the device has, and its screen.
 * `screen` is null when this output cannot settle it: a foldable reports the same
 * orientation for both panels and never says which one is lit, older Xcodes leave
 * the orientation out, and anything unknown is not guessed.
 */
function phoneScreen(output) {
  const panels = (String(output).match(/^\s*Screen Type:\s*Integrated\s*$/gm) || []).length;
  const only = panels === 1 ? connectedScreens(output).find(s => s.type === 'Integrated' && s.name === 'primary') : null;
  const orientation = only && Object.hasOwn(TURNED, only.turned || '') ? TURNED[only.turned] : null;
  return {panels, screen: orientation ? {width: only.width, height: only.height, orientation, target: only.target} : null};
}
// A foldable: the hinge says which panel is lit, by the same reading and the same
// rule as Baguette's own screen check (GuestHinge, HingeAngle.litPanel and
// IntegratedPanel.named in 0.2.10). Compared with it on iPhone Duo, Xcode 27.1, in
// every posture and orientation.
const OPEN_DEGREES = 90;
const FOLDABLE_TURNED = {...TURNED, 'Portrait Upside Down': 'portrait-upside-down'};
/** Degrees from `HingeControl read-angle` ("angle 130"), or null. */
function hingeAngle(output) {
  const value = String(output).match(/^angle (\S+)\s*$/m)?.[1];
  return value !== undefined && Number.isFinite(Number(value)) ? Number(value) : null;
}
/** The lit panel of a device with two, or null when the outputs cannot settle it. */
function foldableScreen(output, degrees) {
  if (!Number.isFinite(degrees) || phoneScreen(output).panels !== 2) return null;
  const [name, litPanel] = degrees >= OPEN_DEGREES ? ['primary-1', 'secondary'] : ['primary', 'primary'];
  const lit = connectedScreens(output).filter(s => s.type === 'Integrated' && s.name === name);
  if (lit.length !== 1 || !Object.hasOwn(FOLDABLE_TURNED, lit[0].turned || '')) return null;
  const {width, height, turned, target} = lit[0];
  return {width, height, orientation: FOLDABLE_TURNED[turned], target: {...target, litPanel}};
}
module.exports = {fixedScreen, phoneScreen, foldableScreen, hingeAngle};
