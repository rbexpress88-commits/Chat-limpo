# Chat privado para duas pessoas

## Colocar no ar
Use uma hospedagem que rode Node.js 18 ou mais novo.
- Comando de build: nenhum (se for obrigatório, `npm install`)
- Comando de início: `npm start`
- Use uma única instância do servidor.
- Variáveis de ambiente (os logins ficam só aqui, nunca no código):
  `USUARIO1`, `SENHA1`, `USUARIO2`, `SENHA2` (senhas com 8 caracteres ou mais)

Use sempre o endereço `https://`.

## Testar no próprio computador
    USUARIO1=a SENHA1=troque-esta-1 USUARIO2=b SENHA2=troque-esta-2 npm start

Depois abra http://localhost:3000

## Instalar no iPhone e receber notificações (iOS 16.4 ou mais novo)
1. Abra o link no Safari, toque em Compartilhar e em "Adicionar à Tela de Início".
2. Abra pelo ícone, entre e toque em **Ativar**.
3. Façam isso nos dois aparelhos com o chat no ar ao mesmo tempo.

Trocar as senhas desativa os avisos até cada pessoa abrir o app de novo.
Opcional: a variável `CHAVE_NOTIFICACOES` (texto longo e aleatório) separa as chaves dos avisos das senhas.

## Privacidade
- A notificação diz só "Nova mensagem", sem o conteúdo. Ela passa pelos servidores da Apple.
- Não pede nome, e-mail ou telefone, e o código não registra IP.
- Mensagens ficam só na memória (últimas 500). Reiniciar o servidor apaga tudo.
- Fotos também ficam só na memória (últimas 40) e são enviadas sem localização nem outros dados escondidos.
- A hospedagem pode registrar IPs, e quem controla o servidor pode, tecnicamente, acessar as mensagens. Não há criptografia de ponta a ponta.
