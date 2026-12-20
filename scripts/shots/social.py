"""Imagen 1280x640 para la vista previa social de GitHub y el post: logo, titular y captura."""
import sys
from PIL import Image, ImageDraw, ImageFilter, ImageFont

shot_path, logo_path, out_path = sys.argv[1:4]
W, H = 1280, 640
F = "C:/Windows/Fonts/"
INK = (11, 11, 12)
CREAM = (236, 230, 218)
MUTED = (160, 154, 144)
WARM = (194, 80, 43)

img = Image.new("RGB", (W, H), INK)
# Luz cálida arriba a la izquierda, como el fondo degradado de la app.
glow = Image.new("L", (W, H), 0)
ImageDraw.Draw(glow).ellipse((-380, -420, 620, 420), fill=90)
glow = glow.filter(ImageFilter.GaussianBlur(140))
img = Image.composite(Image.new("RGB", (W, H), (70, 38, 24)), img, glow)
d = ImageDraw.Draw(img)

# Captura a la derecha, cortada por el borde, con esquinas redondeadas y sombra.
shot = Image.open(shot_path).convert("RGB")
sw = 860
shot = shot.resize((sw, round(shot.height * sw / shot.width)), Image.LANCZOS)
sx, sy = 560, 92
mask = Image.new("L", shot.size, 0)
ImageDraw.Draw(mask).rounded_rectangle((0, 0, shot.width - 1, shot.height - 1), 14, fill=255)
shadow = Image.new("L", (W, H), 0)
ImageDraw.Draw(shadow).rounded_rectangle((sx - 4, sy + 10, sx + shot.width + 4, sy + shot.height + 24), 18, fill=170)
shadow = shadow.filter(ImageFilter.GaussianBlur(22))
img = Image.composite(Image.new("RGB", (W, H), (0, 0, 0)), img, shadow)
img.paste(shot, (sx, sy), mask)
d = ImageDraw.Draw(img)
d.rounded_rectangle((sx, sy, sx + shot.width - 1, sy + shot.height - 1), 14, outline=(58, 56, 52), width=1)

# Texto a la izquierda.
logo = Image.open(logo_path).convert("RGBA")
logo.thumbnail((64, 64), Image.LANCZOS)
img.paste(logo, (64, 92), logo)
d.text((64 + 78, 94), "Rascal", font=ImageFont.truetype(F + "seguisb.ttf", 46), fill=CREAM)

title = ImageFont.truetype(F + "segoeuib.ttf", 40)
y = 196
for line in ["Programa con agentes", "de IA sin perder el", "control de tu repo"]:
    d.text((64, y), line, font=title, fill=CREAM)
    y += 50

body = ImageFont.truetype(F + "segoeui.ttf", 21)
y += 18
for line in ["Claude Code y OpenCode en una app", "de escritorio: intentos aislados,", "aprobación, check e integración."]:
    d.text((64, y), line, font=body, fill=MUTED)
    y += 30

# Pie: código abierto, se buscan colaboradores.
chip = ImageFont.truetype(F + "seguisb.ttf", 18)
text = "Código abierto · se buscan colaboradores"
tw = d.textlength(text, font=chip)
d.rounded_rectangle((64, 540, 64 + tw + 32, 578), 19, fill=WARM)
d.text((80, 547), text, font=chip, fill=(255, 246, 236))
d.text((64, 592), "github.com/ddturizo-eng/rascal", font=ImageFont.truetype(F + "segoeui.ttf", 17), fill=MUTED)

img.save(out_path, optimize=True)
print(out_path, img.size)
