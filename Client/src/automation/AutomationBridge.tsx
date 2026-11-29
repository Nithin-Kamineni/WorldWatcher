import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { AUTOMATION_BROWSER_API } from './enabled';
import { startAutomationRenderer } from './rendererHost';

/** Mounted once at the app root, inside the router (navigation commands route through it).
 * Renders nothing; App lazy-loads it only when `automationAvailable()`. */
export default function AutomationBridge() {
  const navigate = useNavigate();
  // useNavigate's identity changes with the location; the bridge must not restart for that.
  const navRef = useRef(navigate);
  useEffect(() => {
    navRef.current = navigate;
  });
  useEffect(() => startAutomationRenderer({ navigate: (path) => navRef.current(path), exposeBrowserApi: AUTOMATION_BROWSER_API }), []);
  return null;
}
