/**
 * Copiloto por Voz (Web Speech API - pt-BR)
 * Anuncia a próxima parada e quantidade de pacotes sem o entregador precisar olhar a tela.
 */

const STORAGE_KEY = 'despachai_voice_copilot';

export function isVoiceCopilotSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function getSavedVoiceCopilot() {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSavedVoiceCopilot(enabled) {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
  } catch {}
}

function formatAddressForSpeech(rawAddress) {
  if (!rawAddress) return 'próxima entrega';
  let txt = String(rawAddress).trim();
  // Remove CEP e tudo após ' - ' (bairro/cidade já conhecidos) para fala rápida e objetiva
  txt = txt.replace(/\b\d{5}-?\d{3}\b/g, '').split(' - ')[0].trim();
  txt = txt
    .replace(/^R\.?\s+/i, 'Rua ')
    .replace(/^Av\.?\s+/i, 'Avenida ')
    .replace(/^Tv\.?\s+/i, 'Travessa ')
    .replace(/^Trv\.?\s+/i, 'Travessa ')
    .replace(/^P[çc]a\.?\s+/i, 'Praça ')
    .replace(/\bProf\.?\s+/gi, 'Professor ')
    .replace(/\bDr\.?\s+/gi, 'Doutor ')
    .replace(/\bGen\.?\s+/gi, 'General ');
  return txt;
}

export function speakStopAnnouncement(stop, { isFirst = false } = {}) {
  if (!isVoiceCopilotSupported() || !stop) return;
  try {
    window.speechSynthesis.cancel();
    const addr = formatAddressForSpeech(stop.address);
    const pkgCount = Number(stop.packages_count || stop.packages?.length || 1);
    const pkgText = pkgCount > 1 ? `${pkgCount} pacotes` : '1 pacote';
    const prefix = isFirst ? 'Iniciando rota. Primeira parada' : `Parada ${stop.index || ''}`;
    const text = `${prefix}: ${addr}. ${pkgText}.`;

    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'pt-BR';
    utter.rate = 1.05;
    utter.pitch = 1.0;

    const voices = window.speechSynthesis.getVoices?.() || [];
    const ptVoice = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('pt-br'))
      || voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('pt'));
    if (ptVoice) {
      utter.voice = ptVoice;
    }

    window.speechSynthesis.speak(utter);
  } catch {}
}

export function stopVoiceCopilot() {
  if (!isVoiceCopilotSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {}
}
