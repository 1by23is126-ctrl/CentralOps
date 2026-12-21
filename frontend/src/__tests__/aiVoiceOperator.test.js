import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { TextEncoder, TextDecoder } from 'util';

global.TextEncoder = TextEncoder;
global.TextDecoder = TextDecoder;

jest.mock('recharts', () => ({
  ResponsiveContainer: ({ children }) => <div>{children}</div>,
  BarChart: ({ children }) => <div>{children}</div>,
  Bar: () => <div />,
  XAxis: () => <div />,
  YAxis: () => <div />,
  Tooltip: () => <div />,
  CartesianGrid: () => <div />
}));

jest.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    user: { id: '1', name: 'Arjun Rao', email: 'arjun.rao@nexoratech.in', role: 'admin' }
  })
}));

const mockApiGet = jest.fn();
const mockApiPost = jest.fn();
const mockApiDelete = jest.fn();

jest.mock('../services/api', () => ({
  __esModule: true,
  default: {
    get: (...args) => mockApiGet(...args),
    post: (...args) => mockApiPost(...args),
    delete: (...args) => mockApiDelete(...args)
  }
}));

import { AIAssistantProvider } from '../context/AIAssistantContext';
import AIHub from '../pages/AIHub';
import { AIMessageRenderer } from '../components/AIMessageRenderer';

global.IS_REACT_ACT_ENVIRONMENT = true;

if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = jest.fn();
}

function makeSseResponse(events) {
  const payload = events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join('');
  const bytes = new TextEncoder().encode(payload);
  let consumed = false;
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader: () => ({
        read: async () => {
          if (consumed) return { done: true, value: undefined };
          consumed = true;
          return { done: false, value: bytes };
        }
      })
    }
  };
}

const LocationProbe = () => {
  const loc = useLocation();
  return <div data-testid="location-probe">{loc.pathname}</div>;
};

describe('Unified Voice-and-Text Application Operator UI', () => {
  let container;
  let root;
  let activeRecognitionInstance = null;

  class MockSpeechRecognition {
    constructor() {
      this.lang = 'en-US';
      this.continuous = false;
      this.interimResults = false;
      this.onstart = null;
      this.onresult = null;
      this.onerror = null;
      this.onend = null;
      activeRecognitionInstance = this;
    }
    start() {
      if (this.onstart) this.onstart();
    }
    stop() {
      if (this.onend) this.onend();
    }
    abort() {
      if (this.onend) this.onend();
    }
  }

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    localStorage.setItem('token', 'test-jwt');
    activeRecognitionInstance = null;
    window.SpeechRecognition = MockSpeechRecognition;
    mockApiGet.mockReset();
    mockApiPost.mockReset();
    mockApiDelete.mockReset();
    global.fetch = jest.fn();

    mockApiGet.mockImplementation((url) => {
      if (url === '/ai/config') {
        return Promise.resolve({
          data: { data: { config: { activeProvider: 'local-engine', voiceInputSupported: true } } }
        });
      }
      if (url === '/ai/conversations') {
        return Promise.resolve({ data: { data: { conversations: [] } } });
      }
      if (url === '/ai/overview') {
        return Promise.resolve({
          data: {
            data: {
              overview: {
                health: { overall: 88, healthLabel: 'Healthy', factors: [] },
                taskRiskAnalysis: { summary: { activeTotal: 3 }, flaggedTasks: [] },
                workloadInsights: { members: [] },
                recommendations: []
              }
            }
          }
        });
      }
      return Promise.resolve({ data: { data: {} } });
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    delete window.SpeechRecognition;
    container.remove();
    localStorage.clear();
  });

  test('speech recognition populates composer for editing and submits through identical pipeline + navigates on clientEffect', async () => {
    global.fetch.mockImplementation(async (_url, opts) => {
      const parsedBody = JSON.parse(opts.body);
      return makeSseResponse([
        { event: 'chunk', data: { delta: 'Opening Priority Queue.' } },
        {
          event: 'done',
          data: {
            conversation: {
              id: 'conv-voice-1',
              title: parsedBody.message,
              messages: [
                { id: 'u1', role: 'user', content: parsedBody.message, createdAt: new Date().toISOString() },
                {
                  id: 'a1',
                  role: 'assistant',
                  content: 'Opening Priority Queue.',
                  clientEffect: { type: 'navigate', path: '/priority-queue', label: 'AI Priority Queue' },
                  createdAt: new Date().toISOString()
                }
              ]
            },
            message: {
              id: 'a1',
              role: 'assistant',
              content: 'Opening Priority Queue.',
              clientEffect: { type: 'navigate', path: '/priority-queue', label: 'AI Priority Queue' }
            }
          }
        }
      ]);
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/ai-assistant']}>
          <AIAssistantProvider>
            <LocationProbe />
            <Routes>
              <Route path="/ai-assistant" element={<AIHub />} />
              <Route path="/priority-queue" element={<div data-testid="pq-page">Priority Queue View</div>} />
            </Routes>
          </AIAssistantProvider>
        </MemoryRouter>
      );
    });

    const micBtn = container.querySelector('[data-testid="ai-voice-mic-btn"]');
    const input = container.querySelector('[data-testid="ai-query-input"]');
    const submitBtn = container.querySelector('[data-testid="ai-query-submit"]');
    expect(micBtn).not.toBeNull();

    // 1. Click microphone button -> starts speech recognition
    await act(async () => {
      micBtn.click();
    });
    expect(activeRecognitionInstance).not.toBeNull();
    expect(container.querySelector('[data-testid="ai-voice-listening-indicator"]')).not.toBeNull();

    // 2. Simulate spoken command arriving from SpeechRecognition
    await act(async () => {
      activeRecognitionInstance.onresult({
        results: [
          Object.assign([{ transcript: 'open priority' }], { isFinal: false })
        ]
      });
    });
    expect(input.value).toBe('open priority');

    await act(async () => {
      activeRecognitionInstance.onresult({
        results: [
          Object.assign([{ transcript: 'open priority queue' }], { isFinal: true })
        ]
      });
    });
    expect(input.value).toBe('open priority queue');

    // 3. User edits recognized text before sending
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(input, 'Open the Priority Queue');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(input.value).toBe('Open the Priority Queue');

    // 4. Submit -> sends edited text to /api/ai/chat/stream & executes navigation clientEffect
    await act(async () => {
      submitBtn.click();
    });

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const sentPayload = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(sentPayload.message).toBe('Open the Priority Queue');
    expect(container.querySelector('[data-testid="location-probe"]').textContent).toBe('/priority-queue');
  });

  test('displays voice permission error cleanly and renders multi-step destructive confirmation cards', async () => {
    const onConfirm = jest.fn();

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/ai-assistant']}>
          <AIAssistantProvider>
            <AIHub />
            <AIMessageRenderer
              spacious
              conversationId="conv-99"
              onConfirmAction={onConfirm}
              message={{
                id: 'm-multi',
                role: 'assistant',
                content: 'Multi-step workflow prepared.',
                pendingAction: {
                  confirmationId: 'conf-multi-1',
                  status: 'pending',
                  isMultiStep: true,
                  riskLevel: 'destructive',
                  actionLabel: 'Multi-Step Workflow (2 Actions)',
                  summary: '1. Create incident\n2. Cancel meeting',
                  steps: [
                    { stepId: '1', actionLabel: 'Report Incident', summary: 'Log gateway incident' },
                    { stepId: '2', actionLabel: 'Cancel Meeting', summary: 'Cancel meeting #4' }
                  ]
                }
              }}
            />
          </AIAssistantProvider>
        </MemoryRouter>
      );
    });

    const micBtn = container.querySelector('[data-testid="ai-voice-mic-btn"]');
    await act(async () => {
      micBtn.click();
    });
    await act(async () => {
      activeRecognitionInstance.onerror({ error: 'not-allowed' });
    });

    const errBanner = container.querySelector('[data-testid="ai-voice-error"]');
    expect(errBanner).not.toBeNull();
    expect(errBanner.textContent).toMatch(/Microphone permission was denied/i);

    const card = container.querySelector('[data-testid="ai-pending-action-card"]');
    expect(card).not.toBeNull();
    expect(card.textContent).toContain('Destructive');
    expect(card.textContent).toContain('Log gateway incident');
    expect(card.textContent).toContain('Cancel meeting #4');
  });

  test('two-step Enter key voice control: 1st Enter stops listening without submitting, 2nd Enter submits once', async () => {
    global.fetch.mockImplementation(async (_url, opts) => {
      const parsedBody = JSON.parse(opts.body);
      return makeSseResponse([
        { event: 'chunk', data: { delta: 'Task prepared for Rahul.' } },
        {
          event: 'done',
          data: {
            conversation: {
              id: 'conv-voice-enter',
              title: parsedBody.message,
              messages: [
                { id: 'u1', role: 'user', content: parsedBody.message, createdAt: new Date().toISOString() },
                { id: 'a1', role: 'assistant', content: 'Task prepared for Rahul.', createdAt: new Date().toISOString() }
              ]
            },
            message: { id: 'a1', role: 'assistant', content: 'Task prepared for Rahul.' }
          }
        }
      ]);
    });

    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={['/ai-assistant']}>
          <AIAssistantProvider>
            <AIHub />
          </AIAssistantProvider>
        </MemoryRouter>
      );
    });

    const micBtn = container.querySelector('[data-testid="ai-voice-mic-btn"]');
    const input = container.querySelector('[data-testid="ai-query-input"]');
    const badge = () => container.querySelector('[data-testid="ai-command-state-badge"]');
    const hint = () => container.querySelector('[data-testid="ai-voice-hint"]');

    expect(badge().getAttribute('data-command-state')).toBe('idle');

    // Activate microphone -> LISTENING
    await act(async () => {
      micBtn.click();
    });
    expect(badge().getAttribute('data-command-state')).toBe('listening');
    expect(hint().textContent).toContain('Listening · Press Enter to finish');

    // Speak command
    await act(async () => {
      activeRecognitionInstance.onresult({
        results: [
          Object.assign(
            [{ transcript: 'Assign Rahul a high-priority task to complete the authentication module by Monday.' }],
            { isFinal: true }
          )
        ]
      });
    });
    expect(input.value).toBe('Assign Rahul a high-priority task to complete the authentication module by Monday.');

    // First Enter -> stops listening, transitions to TRANSCRIPT_READY, does NOT submit
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(badge().getAttribute('data-command-state')).toBe('transcript_ready');
    expect(hint().textContent).toContain('Transcript ready · Press Enter to send');
    expect(input.value).toBe('Assign Rahul a high-priority task to complete the authentication module by Monday.');

    // Second Enter (plus rapid duplicate Enter) -> submits command exactly once
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const sentPayload = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(sentPayload.message).toBe('Assign Rahul a high-priority task to complete the authentication module by Monday.');
  });
});
