import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';

let mockUser = { id: '2', name: 'Rohan Iyer', email: 'rohan.iyer@nexoratech.in', role: 'manager' };
const mockApiGet = jest.fn();
const mockApiPost = jest.fn();
const mockApiPut = jest.fn();
const mockApiDelete = jest.fn();
const mockWriteText = jest.fn().mockResolvedValue(undefined);

jest.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: mockUser,
  }),
}));

jest.mock('../services/api', () => ({
  __esModule: true,
  default: {
    get: (...args) => mockApiGet(...args),
    post: (...args) => mockApiPost(...args),
    put: (...args) => mockApiPut(...args),
    delete: (...args) => mockApiDelete(...args),
  },
}));

jest.mock('framer-motion', () => {
  const React = require('react');
  const cache = {};
  const motion = new Proxy(
    {},
    {
      get: (_, tag) => {
        if (!cache[tag]) {
          cache[tag] = React.forwardRef(
            ({ initial, animate, exit, transition, whileHover, whileTap, variants, ...props }, ref) =>
              React.createElement(tag, { ...props, ref })
          );
        }
        return cache[tag];
      },
    }
  );
  return {
    __esModule: true,
    motion,
    AnimatePresence: ({ children }) => <>{children}</>,
    MotionConfig: ({ children }) => <>{children}</>,
  };
});

import Meetings from '../pages/Meetings';

global.IS_REACT_ACT_ENVIRONMENT = true;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Meetings Google Meet Integration UI', () => {
  let container;
  let root;

  beforeEach(() => {
    mockUser = { id: '2', name: 'Rohan Iyer', email: 'rohan.iyer@nexoratech.in', role: 'manager' };
    mockApiGet.mockReset();
    mockApiPost.mockReset();
    mockApiPut.mockReset();
    mockApiDelete.mockReset();
    mockWriteText.mockClear();

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: mockWriteText },
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  test('displays Google Meet URL, prominent Join Google Meet button, and copies Meet link', async () => {
    const sampleMeetings = [
      {
        id: '501',
        title: 'Platform Architecture Review',
        date: '2026-12-20',
        startTime: '11:00',
        endTime: '12:00',
        timeZone: 'Asia/Kolkata',
        location: 'Virtual',
        organizer: '2',
        organizerName: 'Rohan Iyer',
        participants: ['3'],
        status: 'scheduled',
        syncStatus: 'SYNCED',
        meetStatus: 'ready',
        meetingLink: 'https://meet.google.com/abc-defg-hij',
        googleEventId: 'evt-501',
        googleCalendarHtmlLink: 'https://calendar.google.com/calendar/event?eid=501',
      },
      {
        id: '502',
        title: 'Pending Conference Standup',
        date: '2026-12-21',
        startTime: '09:30',
        endTime: '10:00',
        timeZone: 'Asia/Kolkata',
        location: 'Virtual',
        organizer: '2',
        organizerName: 'Rohan Iyer',
        participants: ['3'],
        status: 'scheduled',
        syncStatus: 'SYNCED',
        meetStatus: 'pending',
        meetingLink: '',
        googleEventId: 'evt-502',
      },
    ];

    mockApiGet.mockImplementation((url) => {
      if (url === '/meetings') {
        return Promise.resolve({ data: { data: { meetings: sampleMeetings } } });
      }
      if (url.startsWith('/meetings/google/status')) {
        return Promise.resolve({ data: { data: { googleCalendar: { configured: true, connected: true, calendarId: 'primary', defaultTimeZone: 'Asia/Kolkata' } } } });
      }
      if (url === '/meetings/501') {
        return Promise.resolve({
          data: {
            data: {
              meeting: {
                ...sampleMeetings[0],
                participantDetails: [{ userId: '3', name: 'Ananya Menon', email: 'ananya.menon@nexoratech.in' }],
              },
            },
          },
        });
      }
      return Promise.resolve({ data: { data: {} } });
    });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <Meetings />
        </MemoryRouter>
      );
    });
    await flush();

    const joinBtn = document.querySelector('[data-testid="join-meet-501"]');
    expect(joinBtn).not.toBeNull();
    expect(joinBtn.textContent).toMatch(/Join Google Meet/i);
    expect(joinBtn.getAttribute('href')).toBe('https://meet.google.com/abc-defg-hij');

    const meetUrl = document.querySelector('[data-testid="meet-url-501"]');
    expect(meetUrl.textContent).toBe('https://meet.google.com/abc-defg-hij');

    const pendingMsg = document.querySelector('[data-testid="meet-pending-502"]');
    expect(pendingMsg).not.toBeNull();
    expect(pendingMsg.textContent).toMatch(/provisioning/i);

    const copyBtn = document.querySelector('[data-testid="copy-meet-501"]');
    await act(async () => {
      copyBtn.click();
    });
    await flush();
    expect(mockWriteText).toHaveBeenCalledWith('https://meet.google.com/abc-defg-hij');
    expect(copyBtn.textContent).toMatch(/Copied/i);

    // Open details drawer and verify Meet section & Copy button
    const detailsBtn = document.querySelector('[data-testid="view-meeting-501"]');
    await act(async () => {
      detailsBtn.click();
    });
    await flush();

    const detailJoin = document.querySelector('[data-testid="detail-join-meet"]');
    expect(detailJoin).not.toBeNull();
    expect(detailJoin.getAttribute('href')).toBe('https://meet.google.com/abc-defg-hij');

    const detailCopy = document.querySelector('[data-testid="detail-copy-meet"]');
    await act(async () => {
      detailCopy.click();
    });
    await flush();
    expect(mockWriteText).toHaveBeenCalledTimes(2);
  });

  test('employee participant can view, join, and copy Meet link for invited meetings', async () => {
    mockUser = { id: '3', name: 'Ananya Menon', email: 'ananya.menon@nexoratech.in', role: 'employee' };

    mockApiGet.mockImplementation((url) => {
      if (url === '/meetings/my-meetings') {
        return Promise.resolve({
          data: {
            data: {
              meetings: [
                {
                  id: '601',
                  title: 'Sprint Sync',
                  date: '2026-12-22',
                  startTime: '15:00',
                  endTime: '16:00',
                  location: 'Virtual',
                  organizer: '2',
                  organizerName: 'Rohan Iyer',
                  participants: ['3'],
                  status: 'scheduled',
                  syncStatus: 'SYNCED',
                  meetStatus: 'ready',
                  meetingLink: 'https://meet.google.com/emp-join-now',
                },
              ],
            },
          },
        });
      }
      return Promise.resolve({ data: { data: {} } });
    });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <Meetings />
        </MemoryRouter>
      );
    });
    await flush();

    // Schedule button hidden for employees, but Join & Copy remain accessible
    expect(document.querySelector('[data-testid="create-meeting-btn"]')).toBeNull();
    const joinBtn = document.querySelector('[data-testid="join-meet-601"]');
    expect(joinBtn).not.toBeNull();
    expect(joinBtn.getAttribute('href')).toBe('https://meet.google.com/emp-join-now');

    const copyBtn = document.querySelector('[data-testid="copy-meet-601"]');
    await act(async () => {
      copyBtn.click();
    });
    await flush();
    expect(mockWriteText).toHaveBeenCalledWith('https://meet.google.com/emp-join-now');
  });

  test('scheduling modal enables generateMeet by default when Google Calendar is connected', async () => {
    mockApiGet.mockImplementation((url) => {
      if (url === '/meetings') return Promise.resolve({ data: { data: { meetings: [] } } });
      if (url.startsWith('/meetings/google/status')) {
        return Promise.resolve({ data: { data: { googleCalendar: { configured: true, connected: true, calendarId: 'primary' } } } });
      }
      if (url === '/meetings/invitees') {
        return Promise.resolve({
          data: { data: { employees: [{ id: '3', name: 'Ananya Menon', email: 'ananya.menon@nexoratech.in' }] } },
        });
      }
      return Promise.resolve({ data: { data: {} } });
    });
    mockApiPost.mockResolvedValue({ data: { data: { meeting: { id: '700' }, warnings: [] } } });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <Meetings />
        </MemoryRouter>
      );
    });
    await flush();

    await act(async () => {
      document.querySelector('[data-testid="create-meeting-btn"]').click();
    });
    await flush();

    const generateCheckbox = document.querySelector('[data-testid="generate-meet-checkbox"]');
    expect(generateCheckbox).not.toBeNull();
    expect(generateCheckbox.checked).toBe(true);
    expect(generateCheckbox.disabled).toBe(false);
  });

  test('displays Unknown / Not Verified and Verified Available availability statuses cleanly in Meetings UI', async () => {
    mockApiGet.mockImplementation((url) => {
      if (url === '/meetings') return Promise.resolve({ data: { data: { meetings: [] } } });
      if (url.startsWith('/meetings/google/status')) {
        return Promise.resolve({
          data: {
            data: {
              googleCalendar: {
                configured: true,
                connected: true,
                needsReauthorization: true,
                freeBusyAuthorized: false,
                calendarId: 'primary',
                defaultTimeZone: 'Asia/Kolkata',
              },
            },
          },
        });
      }
      if (url === '/meetings/invitees') {
        return Promise.resolve({
          data: { data: { employees: [{ userId: '3', id: '3', name: 'Ananya Menon', email: 'ananya.menon@nexoratech.in' }] } },
        });
      }
      return Promise.resolve({ data: { data: {} } });
    });

    mockApiPost.mockResolvedValueOnce({
      data: {
        data: {
          availabilityStatus: 'unknown_not_verified',
          statusLabel: 'Unknown / Not Verified',
          needsReauthorization: true,
          note: 'Google Calendar requires re-authorization for calendar.events.freebusy.',
          participantStatuses: [
            { userId: '3', name: 'Ananya Menon', status: 'unknown_not_verified', statusLabel: 'Unknown / Not Verified' },
          ],
          slots: [
            { date: '2026-12-22', startTime: '09:30', endTime: '10:30', available: null, status: 'unknown_not_verified' },
            { date: '2026-12-22', startTime: '11:00', endTime: '12:00', available: false, status: 'conflict' },
            { date: '2026-12-22', startTime: '14:00', endTime: '15:00', available: true, status: 'verified_available' },
          ],
        },
      },
    });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <Meetings />
        </MemoryRouter>
      );
    });
    await flush();

    // Re-authorize FreeBusy button shown in Calendar settings modal
    const calendarSettingsBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      /Google Calendar|Calendar Settings/i.test(b.textContent || '')
    );
    expect(calendarSettingsBtn).toBeTruthy();
    await act(async () => {
      calendarSettingsBtn.click();
    });
    await flush();
    expect(document.body.textContent).toMatch(/Re-authorize FreeBusy/i);

    const closeModalBtn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === 'Close');
    if (closeModalBtn) {
      await act(async () => {
        closeModalBtn.click();
      });
      await flush();
    }

    // Open scheduling modal and check availability slots UI
    await act(async () => {
      document.querySelector('[data-testid="create-meeting-btn"]').click();
    });
    await flush();

    const suggestBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      /Suggest available slots/i.test(b.textContent || '')
    );
    expect(suggestBtn).toBeTruthy();
    await act(async () => {
      suggestBtn.click();
    });
    await flush();

    const panel = document.querySelector('[data-testid="slot-advice-panel"]');
    expect(panel).not.toBeNull();
    expect(panel.textContent).toMatch(/Unknown \/ Not Verified/i);
    expect(panel.textContent).toMatch(/Ananya Menon: Unknown \/ Not Verified/i);
    expect(panel.textContent).toMatch(/09:30–10:30\s*\(Unverified\)/i);
    expect(panel.textContent).toMatch(/11:00–12:00\s*\(Conflict\)/i);
    expect(panel.textContent).toMatch(/14:00–15:00\s*\(Verified\)/i);
  });
});
