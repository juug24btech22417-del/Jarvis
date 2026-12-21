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
 [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);
 [DllImport("winmm.dll")] static extern uint timeEndPeriod(uint ms);
 public static void Park(IntPtr w,int x,int y){
   var p=new Point(x-6,y-6);
   if(GetForegroundWindow()!=w||GetAncestor(WindowFromPoint(p),2)!=w||GetAsyncKeyState(1)<0)throw new Exception("Pointer or window changed.");
   Move(p);Thread.Sleep(95);
 }
 public static void Stroke(IntPtr window,Point[] line,string flag,string epoch,long deadline){
   bool held=false;
   bool timer=timeBeginPeriod(1)==0;
   Point last=new Point();
   try{
     foreach(Point p in line){
       string now=System.IO.File.Exists(flag+".epoch")?System.IO.File.ReadAllText(flag+".epoch"):"";
       if(now!=epoch||System.IO.File.Exists(flag)||DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()>deadline)throw new Exception("Stopped.");
       if(GetForegroundWindow()!=window||GetAncestor(WindowFromPoint(p),2)!=window)throw new Exception("Canvas obscured or focus changed.");
       Point cursor;
       if(!GetCursorPos(out cursor)||(held&&Math.Abs(cursor.X-last.X)+Math.Abs(cursor.Y-last.Y)>5)||(!held&&GetAsyncKeyState(1)<0)||GetAsyncKeyState(17)<0||GetAsyncKeyState(18)<0)throw new Exception("Pointer in use.");
       if(held){
         int steps=(int)Math.Ceiling(Math.Max(Math.Abs(p.X-last.X),Math.Abs(p.Y-last.Y))/18.0);
         for(int i=1;i<steps;i++){
           Point next=new Point(last.X+(p.X-last.X)*i/steps,last.Y+(p.Y-last.Y)*i/steps);
           if(GetForegroundWindow()!=window||GetAncestor(WindowFromPoint(next),2)!=window||System.IO.File.Exists(flag)||DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()>deadline||(System.IO.File.Exists(flag+".epoch")?System.IO.File.ReadAllText(flag+".epoch"):"")!=epoch)throw new Exception("Interrupted.");
           Move(next);Thread.Sleep(5);
         }
       }
       Move(p);
       last=p;
       Thread.Sleep(21);
       if(GetForegroundWindow()!=window||!GetCursorPos(out cursor)||cursor!=p)throw new Exception("Focus or pointer changed.");
       if(!held){mouse_event(2,0,0,0,UIntPtr.Zero);held=true;Thread.Sleep(25);}
     }
   }finally{if(held){mouse_event(4,0,0,0,UIntPtr.Zero);Thread.Sleep(24);}if(timer)timeEndPeriod(1);}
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
 // Use a verified monochrome region only. Never seed the unbounded background.
 static int[] Read(int x,int y,int n) {
   var pixels=new int[n*n];
   using(var b=new Bitmap(n,n)){
     using(var g=Graphics.FromImage(b))g.CopyFromScreen(x,y,0,0,b.Size);
     var data=b.LockBits(new Rectangle(0,0,n,n),System.Drawing.Imaging.ImageLockMode.ReadOnly,System.Drawing.Imaging.PixelFormat.Format32bppArgb);
     try {Marshal.Copy(data.Scan0,pixels,0,pixels.Length);}finally{b.UnlockBits(data);}
   }
   return pixels;
 }
 static int[] last;
 public static void Remember(int x,int y,int n){last=Read(x,y,n);}
 public static int[] Seeds(int x,int y,int n){
   var px=Read(x,y,n);
   if(last==null||last.Length!=px.Length)throw new Exception("No active drawing.");
   for(int i=0;i<px.Length;i++)if(last[i]!=px[i])throw new Exception("Drawing changed. No colour applied.");
   var seeds=new System.Collections.Generic.List<int>();
   var queue=new int[n*n];
   for(int p=0;p<px.Length;p++){
     if((px[p]&0xffffff)!=0xffffff)continue;
     int count=1;queue[0]=p;px[p]=0;
     bool outside=false;
     for(int k=0;k<count;k++){
       int q=queue[k],cx=q%n,cy=q/n;
       if(cx==0||cy==0||cx==n-1||cy==n-1)outside=true;
       for(int d=0;d<4;d++){
         int t=q+(d==0?-1:d==1?1:d==2?-n:n);
         if(t<0||t>=px.Length||(px[t]&0xffffff)!=0xffffff)continue;
         px[t]=0;queue[count++]=t;
       }
     }
     if(!outside&&count>=45)seeds.Add(queue[count/2]);
   }
   return seeds.ToArray();
 }
 public static bool Filled(int x,int y,int n,int p){
   var now=Read(x,y,n);
   if(now[p]==last[p])return false;
   for(int i=0;i<n;i++)if(now[i]!=last[i]||now[i*n]!=last[i*n]||now[i*n+n-1]!=last[i*n+n-1]||now[n*n-1-i]!=last[n*n-1-i])throw new Exception("Background changed. Check Paint and use Undo.");
   return true;
 }
 public static bool ClearTarget(IntPtr window,int x,int y,int size){
   if(GetForegroundWindow()!=window||x<0||y<0||x+size>=GetSystemMetrics(0)||y+size>=GetSystemMetrics(1))return false;
   for(int u=0;u<=12;u++)for(int v=0;v<=12;v++)
     if(GetAncestor(WindowFromPoint(new Point(x+size*u/12,y+size*v/12)),2)!=window)return false;
   return true;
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
      if([JarvisCanvas]::ClearTarget($hwnd,$candidate,$y,$side) -and [JarvisCanvas]::Ink($candidate,$y,$side) -eq 0){$x=$candidate;$size=$side;break search}
    }
  }
  if($null -eq $x){throw 'No blank area available. Open a new Paint document.'}
  if($canvas.Current.Name -notmatch 'Pencil'){$null=Invoke-JarvisControl $req; Start-Sleep -Milliseconds 120}
  Assert-CurrentTurn $req
  if(![JarvisCanvas]::ClearTarget($hwnd,$x,$y,$size)){throw 'Paint lost focus or part of the canvas is covered. Bring Paint forward and retry.'}
  $flag=Join-Path $env:TEMP 'jarvis-synapse-stop.flag'
  $script:recentSketch=$null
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
  Assert-CurrentTurn $req
  [JarvisCanvas]::Park($hwnd,$x,$y)
  [JarvisCanvas]::Remember($x,$y,$size)
  $script:recentSketch=@{hwnd=$hwnd;bounds=$bounds;x=$x;y=$y;size=$size;key=$req.key}
  return @{ok=$true;status="Paint linework verified (paths $count, $ink changed pixels). Unsaved. Check the subject visually."}
}

function Invoke-JarvisFill($req) {
  $s=$script:recentSketch
  if(!$s -or $s.key -ne $req.key -or $s.hwnd.ToInt64() -ne [long]$req.hwnd){throw 'No unchanged Jarvis sketch is available in this window.'}
  $root=[Windows.Automation.AutomationElement]::FromHandle($s.hwnd)
  $canvas=Find-CalcControl $root 'image'
  function Check-Target{
    Assert-CurrentTurn $req
    if($root.Current.Name -ne 'Untitled - Paint' -or $canvas.Current.BoundingRectangle -ne $s.bounds -or ![JarvisCanvas]::ClearTarget($s.hwnd,$s.x,$s.y,$s.size)){
      throw 'Paint changed or the canvas is covered. Bring the original canvas back.'
    }
  }
  Check-Target
  $color=[string]$req.color
  $swatch=Get-JarvisControl $root 'ListItem' $color
  if(!$swatch){throw "Paint has no visible $color swatch. Expand Paint or choose a palette colour."}
  [JarvisCanvas]::Park($s.hwnd,$s.x,$s.y)
  $seeds=@([JarvisCanvas]::Seeds($s.x,$s.y,$s.size))
  if(!$seeds.Count -or $seeds.Count -gt 18){throw 'No safe set of closed regions. The background was left alone.'}
  $flag=Join-Path $env:TEMP 'jarvis-synapse-stop.flag'
  $null=Invoke-JarvisControl $req
  Check-Target
  $swatch.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
  Start-Sleep -Milliseconds 120
  if(!(Get-JarvisControl $root 'RadioButton' "Colour 1: $color") -and !(Get-JarvisControl $root 'RadioButton' "Color 1: $color")){throw 'Could not verify the primary colour in Paint.'}
  [JarvisCanvas]::Park($s.hwnd,$s.x,$s.y)
  $null=[JarvisCanvas]::Seeds($s.x,$s.y,$s.size)
  $count=0
  foreach($seed in $seeds){
    Check-Target
    if($canvas.Current.Name -notmatch 'Fill'){throw 'The active Paint tool changed.'}
    $point=[Drawing.Point]::new(($s.x+($seed%$s.size)),($s.y+[Math]::Floor($seed/$s.size)))
    [JarvisCanvas]::Stroke($s.hwnd,[Drawing.Point[]]@($point),$flag,$req.epoch,$req.deadline)
    Start-Sleep -Milliseconds 75
    if(![JarvisCanvas]::Filled($s.x,$s.y,$s.size,$seed)){throw 'A region did not change. Check the partial fill in Paint.'}
    $count++
  }
  $script:recentSketch=$null
  Check-Target
  $req.name='Pencil'
  $null=Invoke-JarvisControl $req
  $black=Get-JarvisControl $root 'ListItem' 'Black'
  if($black){Check-Target; $black.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()}
  return @{ok=$true;status="Filled $count enclosed areas with $color in Paint. The outer edge is unchanged. Unsaved."}
}
