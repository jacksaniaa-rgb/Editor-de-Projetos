# Editor de Detalhamento

Sistema reutilizável offline para gerar e editar pranchas de detalhamento técnico em formato A4 paisagem (`297 x 210 mm`).

## Arquivos
- `gerar_projeto.py`: lê a pasta do cliente (`.sav`/`.promob`, prints `.png`/`.jpg` e Contrato `.pdf`/`.docx`) e gera `projeto.json`.
- `editor_detalhamento.html`: aplicativo visual offline no navegador (Chrome/Edge) com cotas inteligentes, chamadas, PNGs sobrepostos e exportação seletiva de PDF.
- `servidor_editor.py`: servidor HTTP local (`127.0.0.1:8765`) para salvar `projeto.json` direto na pasta do cliente, otimizar miniaturas e gerar PDF vetorial A4 em alta resolução.
- `Gerar_Projeto.bat`: arraste qualquer pasta de cliente em cima deste arquivo para gerar `projeto.json` e abrir no editor.
- `Abrir_Editor.bat`: abre o editor com o último projeto carregado (ou arraste um `projeto.json`).

## Linha de Comando
```powershell
python gerar_projeto.py "C:\Caminho\Para\Pasta-Cliente" --abrir
```
Opções úteis: `--sav`, `--contrato`, `--prints`, `--logo`, `--saida`.

## Atalhos no Editor
- `C`: Desenhar nova cota (segure `Shift` para travar horizontal/vertical)
- `T`: Inserir nova chamada com ponta vermelha
- `Duplo clique` no número/texto: Editar na hora (`Enter` confirma, `Esc` cancela)
- `Ctrl + D`: Duplicar elemento selecionado
- `Ctrl + Z` / `Ctrl + Y`: Desfazer / Refazer
- `Ctrl + S`: Salvar `projeto.json`
- `Setas`: Mover elemento em `0,5 mm` (`Shift + Seta` move `5 mm`)
- `Ctrl + Roda do mouse` / `Espaço + Arrastar`: Zoom e navegação
