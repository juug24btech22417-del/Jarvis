# Sketch exclusively on the empty visible canvas. Never open, save or replace a document.
function Invoke-JarvisSketch($req) {
  if(!('JarvisCanvas' -as [type])){
    Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Drawing;
public static class JarvisCanvas {
 [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
 static void Move(Point p){
   int w=GetSystemMetrics(0),h=GetSystemMetrics(1);
   if(p.X<0||p.Y<0||p.X>=w||p.Y>=h)throw new Exception("Move Paint to the primary display.");
   uint x=(uint)(((p.X+.5)*65536.0)/w),y=(uint)(((p.Y+.5)*65536.0)/h);
   mouse_event(0xA001,x,y,0,UIntPtr.Zero);
 }
 [DllImport("user32.dll")] static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extra);
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point p);
 [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint f);
 [DllImport("user32.dll")] static extern short GetAsyncKeyState(int k);
 [DllImport("user32.dll")] static extern bool GetCursorPos(out Point p);
 public static void Stroke(IntPtr window,Point[] line,string flag,string epoch,long deadline){
   bool held=false;
   Point last=new Point();
   try{
     foreach(Point p in line){
       string now=System.IO.File.Exists(flag+".epoch")?System.IO.File.ReadAllText(flag+".epoch"):"";
       if(now!=epoch||System.IO.File.Exists(flag)||DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()>deadline)throw new Exception("Stopped.");
       if(GetForegroundWindow()!=window||GetAncestor(WindowFromPoint(p),2)!=window)throw new Exception("Canvas obscured or focus changed.");
       Point cursor;
       if(!GetCursorPos(out cursor)||(held&&Math.Abs(cursor.X-last.X)+Math.Abs(cursor.Y-last.Y)>5)||(!held&&GetAsyncKeyState(1)<0)||GetAsyncKeyState(17)<0||GetAsyncKeyState(18)<0)throw new Exception("Pointer in use.");
       if(held){
         int steps=(int)Math.Ceiling(Math.Max(Math.Abs(p.X-last.X),Math.Abs(p.Y-last.Y))/12.0);
         for(int i=1;i<steps;i++){
           Point next=new Point(last.X+(p.X-last.X)*i/steps,last.Y+(p.Y-last.Y)*i/steps);
           if(GetForegroundWindow()!=window||GetAncestor(WindowFromPoint(next),2)!=window||System.IO.File.Exists(flag)||DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()>deadline||(System.IO.File.Exists(flag+".epoch")?System.IO.File.ReadAllText(flag+".epoch"):"")!=epoch)throw new Exception("Interrupted.");
           Move(next);Thread.Sleep(7);
         }
       }
       Move(p);
       last=p;
       Thread.Sleep(32);
       if(GetForegroundWindow()!=window||!GetCursorPos(out cursor)||cursor!=p)throw new Exception("Focus or pointer changed.");
       if(!held){mouse_event(2,0,0,0,UIntPtr.Zero);held=true;Thread.Sleep(36);}
     }
   }finally{if(held){mouse_event(4,0,0,0,UIntPtr.Zero);Thread.Sleep(40);}}
 }
 public static bool Matches(int x,int y,int size,Point[] line){
   using(var img=new Bitmap(size,size)){
     using(var g=Graphics.FromImage(img)){g.CopyFromScreen(x,y,0,0,new Size(size,size));}
     int hits=0,total=0;
     for(int i=1;i<line.Length;i++){
       for(int t=0;t<=8;t++){
         int px=(line[i-1].X*(8-t)+line[i].X*t)/8-x;
         int py=(line[i-1].Y*(8-t)+line[i].Y*t)/8-y;
         bool marked=false;
         for(int dx=-2;dx<=2&&!marked;dx++)for(int dy=-2;dy<=2;dy++){
           if(px+dx<0||py+dy<0||px+dx>=size||py+dy>=size)continue;
           var c=img.GetPixel(px+dx,py+dy);
           if(c.R<248||c.G<248||c.B<248){marked=true;break;}
         }
         if(marked)hits++;
         total++;
       }
     }
     return total>0 && hits>=total*.85;
   }
 }
 public static int Ink(int x,int y,int size){
   using(var img=new Bitmap(size,size)){
     using(var g=Graphics.FromImage(img)){g.CopyFromScreen(x,y,0,0,new Size(size,size));}
     int count=0;
     for(int i=0;i<size;i++)for(int j=0;j<size;j++){
       var c=img.GetPixel(i,j);
       if(c.R<248||c.B<248||c.G<248)count++;
     }
     return count;
   }
 }
}
'@
  }
  $hwnd=[intptr][long]$req.hwnd
  $root=[Windows.Automation.AutomationElement]::FromHandle($hwnd)
  $canvas=Find-CalcControl $root 'image'
  if(!$canvas -or $canvas.Current.Name -notmatch 'Canvas' -or $root.Current.Name -notmatch '^Untitled - Paint$'){throw 'Open a new blank, untitled Paint canvas first.'}
  $bounds=$canvas.Current.BoundingRectangle
  $size=[int][Math]::Min(460.0,[Math]::Min($bounds.Width,$bounds.Height)-44)
  if($size -lt 150){throw 'Enlarge the visible Paint canvas.'}
  $x=$null
  :search foreach($side in @($size,[int]($size*.75),[int]($size*.58),[int]($size*.47))){
    if($side -lt 125){break}
    $cx=[int]($bounds.X+($bounds.Width-$side)/2)
    $y=[int]($bounds.Y+($bounds.Height-$side)/2)
    $left=[int]$bounds.Left+16
    $right=[int]$bounds.Right-$side-16
    $positions=@($cx,$left,$right)
    for($pos=$left;$pos -le $right;$pos+=22){$positions+=$pos}
    foreach($candidate in $positions){
      Assert-CurrentTurn $req
      if([JarvisCanvas]::Ink($candidate,$y,$side) -eq 0){$x=$candidate;$size=$side;break search}
    }
  }
  if($null -eq $x){throw 'No blank area available. Open a new Paint document.'}
  $null=Invoke-JarvisControl $req
  $flag=Join-Path $env:TEMP 'jarvis-synapse-stop.flag'
  $count=0
  $strokes=@()
  foreach($path in $req.paths){
    Assert-CurrentTurn $req
    if($canvas.Current.BoundingRectangle -ne $bounds -or $canvas.Current.Name -notmatch 'Pencil'){throw 'Canvas or tool changed. Drawing stopped.'}
    $line=@()
    for($i=0;$i -lt $path.Length;$i+=2){
      $u=[double]$path[$i];$v=[double]$path[$i+1]
      if($u -lt 0 -or $u -gt 100 -or $v -lt 0 -or $v -gt 100){throw 'Invalid point.'}
      $line+=[Drawing.Point]::new([int]($x+$size*$u/100),[int]($y+$size*$v/100))
    }
    [JarvisCanvas]::Stroke($hwnd,$line,$flag,$req.epoch,$req.deadline)
    $strokes+=,([Drawing.Point[]]$line)
    $count++
    if($count -eq 1){
      Start-Sleep -Milliseconds 70
      if(![JarvisCanvas]::Matches($x,$y,$size,$line)){throw 'Paint missed part of the linework. Check the partial drawing.'}
    }
  }
  Start-Sleep -Milliseconds 130
  if([JSynapseWin]::GetForegroundWindow() -ne $hwnd -or $canvas.Current.BoundingRectangle -ne $bounds){throw 'Canvas changed. Check the partial sketch.'}
  $ink=[JarvisCanvas]::Ink($x,$y,$size)
  if($ink -lt 30){throw 'No visible strokes. Check the pencil color and zoom.'}
  foreach($line in $strokes){
    if(![JarvisCanvas]::Matches($x,$y,$size,$line)){throw 'Paint missed part of the linework. Check the partial drawing.'}
  }
  return @{ok=$true;status="Paint linework verified (paths $count, $ink changed pixels). Unsaved. Check the subject visually."}
}
