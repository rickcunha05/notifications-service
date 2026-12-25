const fs = require('node:fs');
const path = require('node:path');

const template = fs.readFileSync(path.join(__dirname, 'acesso.html'), 'utf8');
const mensagens = {
  "confirmacao": {
    "assunto": "Confirme seu e-mail | Brava Ilha",
    "preheader": "Abra o link para confirmar o e-mail da sua conta Brava Ilha.",
    "titulo": "Confirme seu e-mail",
    "mensagem": "Seu cadastro na Brava Ilha está pronto. Clique no botão para confirmar que este endereço é seu.",
    "acao": "Confirmar meu e-mail",
    "validade": "Este link vale por 24 horas.",
    "orientacao": "Se você não criou uma conta na Brava Ilha, pode ignorar esta mensagem."
  },
  "recuperacao": {
    "assunto": "Redefina sua senha | Brava Ilha",
    "preheader": "Abra o link para escolher uma nova senha para sua conta.",
    "titulo": "Redefina sua senha",
    "mensagem": "Recebemos um pedido para alterar a senha da sua conta Brava Ilha. Clique no botão para escolher uma nova senha.",
    "acao": "Criar nova senha",
    "validade": "Este link vale por 1 hora.",
    "orientacao": "Se o pedido não foi seu, ignore esta mensagem. Sua senha continua a mesma."
  }
};

function escaparHtml(valor) {
  const entidades = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return valor.replace(/[&<>"']/g, caractere => entidades[caractere]);
}

/**
 * Gera as partes de uma mensagem Nodemailer. A Auth fornece o link completo
 * da ação e controla o token, sua validade e o uso único.
 * @param {'confirmacao' | 'recuperacao'} tipo
 * @param {string} urlAcao
 */
function renderEmailAcesso(tipo, urlAcao) {
  if (!Object.hasOwn(mensagens, tipo)) throw new Error('Tipo de e-mail de acesso desconhecido.');
  const url = new URL(urlAcao);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || !(url.protocol === 'https:' || (url.protocol === 'http:' && local))) {
    throw new Error('URL de ação inválida.');
  }

  const conteudo = { ...mensagens[tipo], urlAcao: url.href };
  const html = template.replace(/{{(\w+)}}/g, (_, campo) => escaparHtml(conteudo[campo]));
  const text = [
    'BRAVA ILHA · Área do torcedor',
    conteudo.titulo,
    conteudo.mensagem,
    conteudo.acao + '\n' + url.href,
    conteudo.validade,
    conteudo.orientacao,
  ].join('\n\n');

  return {
    subject: conteudo.assunto,
    html,
    text,
    attachments: [{
      filename: 'emblema.png',
      path: path.join(__dirname, 'emblema.png'),
      cid: 'emblema@bravailha',
      contentType: 'image/png',
      contentDisposition: 'inline',
    }],
  };
}

module.exports = { renderEmailAcesso };
