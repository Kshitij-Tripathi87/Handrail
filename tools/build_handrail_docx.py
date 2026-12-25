#!/usr/bin/env python3
"""Build Handrail DOCX documents from their Markdown sources.
Requires Python 3.10+, python-docx, Pillow and Graphviz (dot). Run from any directory.
The PRD contains explicit requirements-catalogue page breaks for review and annotation.
"""
import re, subprocess
from pathlib import Path
from PIL import Image
from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

ROOT=Path(__file__).resolve().parent.parent
DOCS=ROOT/"docs"
DIAGRAMS=DOCS/"architecture"
OUTPUT=ROOT/"generated_docs"
OUTPUT.mkdir(exist_ok=True)
for name in ('architecture','deployment','experience'):
 subprocess.run(['dot','-Tpng','-Gdpi=160',str(DIAGRAMS/f'{name}.dot'),'-o',str(OUTPUT/f'{name}.png')],check=True)

def build(src,out):
 d=Document(); sec=d.sections[0]; sec.top_margin=sec.bottom_margin=Inches(.85); sec.left_margin=sec.right_margin=Inches(.85)
 for name in ['Normal','Title','Heading 1','Heading 2','Heading 3']:
  st=d.styles[name]; st.font.name='Times New Roman'; st.font.color.rgb=RGBColor.from_string('17283A')
 d.styles['Normal'].font.size=Pt(11); d.styles['Normal'].paragraph_format.space_after=Pt(5)
 d.styles['Title'].font.size=Pt(19)
 for n,s in [('Heading 1',15),('Heading 2',13),('Heading 3',11.5)]: d.styles[n].font.size=Pt(s)
 sec.footer.paragraphs[0].alignment=WD_ALIGN_PARAGRAPH.CENTER
 sec.footer.paragraphs[0].add_run('Handrail  |  Working draft  |  21 December 2026')
 lines=(DOCS/src).read_text().splitlines(); i=0; diag=0
 def clean(s):
  s=re.sub(r'\[([^\]]+)\]\(([^)]+)\)',r'\1 (\2)',s)
  return s.replace('**','').replace('`','')
 while i<len(lines):
  line=lines[i]
  if line.strip()=='<!-- PAGEBREAK -->': d.add_page_break()
  elif line.startswith('```'):
   kind=line[3:]; i+=1; body=[]
   while i<len(lines) and not lines[i].startswith('```'): body.append(lines[i]); i+=1
   if kind=='mermaid':
    img=OUTPUT/('experience.png' if src=='Handrail_Application_Design.md' else ('architecture.png' if diag==0 else 'deployment.png')); w,h=Image.open(img).size; width=min(5.2,6.1*w/h); d.add_picture(str(img),width=Inches(width)); diag+=1
   else:
    para=d.add_paragraph(); para.paragraph_format.left_indent=Inches(.2)
    run=para.add_run('\n'.join(body)); run.font.name='Consolas'; run.font.size=Pt(8)
  elif line.startswith('|'):
   rows=[]
   while i<len(lines) and lines[i].startswith('|'):
    cells=[clean(x.strip()) for x in lines[i].strip('|').split('|')]
    if not all(re.fullmatch(r'[-: ]+',x or '-') for x in cells): rows.append(cells)
    i+=1
   i-=1
   if rows:
    t=d.add_table(rows=0,cols=max(map(len,rows))); t.style='Light Shading Accent 1'
    for j,row in enumerate(rows):
     cells=t.add_row().cells
     for k,val in enumerate(row):
      cells[k].text=val
      for para in cells[k].paragraphs:
       for run in para.runs: run.font.name='Times New Roman'; run.font.size=Pt(9); run.bold=j==0
     if j==0:
      prop=t.rows[-1]._tr.get_or_add_trPr(); h=OxmlElement('w:tblHeader'); h.set(qn('w:val'),'true'); prop.append(h)
  elif line.startswith('# '): d.add_heading(clean(line[2:]),0)
  elif line.startswith('## '): d.add_heading(clean(line[3:]),1)
  elif line.startswith('### '): d.add_heading(clean(line[4:]),2)
  elif line.strip():
   bullet=line.startswith('- ')
   d.add_paragraph(clean(line[2:] if bullet else line),style='List Bullet' if bullet else None)
  i+=1
 d.save(OUTPUT/out)

for src,out in [('handrail_master_plan.md','Handrail_Master_Plan.docx'),('Handrail_PRD.md','Handrail_PRD.docx'),('Handrail_Technology_Stack.md','Handrail_Technology_Stack.docx'),('Handrail_Application_Design.md','Handrail_Application_Design.docx')]:
 build(src,out); print(out)
